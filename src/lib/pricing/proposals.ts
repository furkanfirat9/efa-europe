import type { ProductSource } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { calculateShippingCosts } from '@/lib/calculator/profitCalculator';
import { getCbrRates } from '@/lib/fx/cbr';
import { getEcbEurPln, getEcbEurUsd } from '@/lib/fx/ecb';
import { getOzonHeaders, ozonFetch } from '@/lib/ozon/gate';
import type { OrderProfitBreakdown } from '@/lib/orders/profit';
import { pickBestOffer, SOURCING, type CeneoOffer, type RejectedOffer } from '@/lib/sourcing/ceneoRules';
import { deliveryDays, dispatchDays } from '@/lib/sourcing/deliveryDate';
import {
  OZON_GLOBAL_FEES,
  PRICING,
  REAL_WEIGHT_MIN_G,
  costBase,
  decidePrice,
  platformCapUsdFor,
  profitAt,
  shippingWeight,
  storefrontFactorFor,
  type CostBase,
  type PriceRule,
  type WeightSource,
} from './rules';

/**
 * Mağazadaki her ürün için fiyat ve stok önerisi. Hiçbir şey yazmaz; öneri ekranı ve
 * (kullanıcı onayından sonra) uygulama adımı bu listeyi kullanır.
 *
 * Kaynaklar: ProductSource (Amazon.de ve amazon.pl alışı, ağırlık, stok — haftalık tarayıcı taraması),
 * Ozon /v5/product/info/prices (fiyat, komisyon, en ucuz rakip), /v4/product/info/stocks, teslim edilmiş
 * siparişlerin kargo tahakkukları (gerçek kargo ağırlığı).
 *
 * Tedarik kanalı: o an alınabilen kanallardan depoya en ucuz geleni — Amazon.de, amazon.pl (stokta, satıcı
 * Amazon, fiyat var, teslimi Ozon'un gönderim süresini kaçırmıyor) ve Ceneo'daki en uygun güvenilir teklif
 * (src/lib/sourcing/ceneoRules.ts).
 */

const STORE = 'store1';

export type StockAction = 'keep' | 'close' | 'open';
export type SupplySource = 'amazon-de' | 'amazon-pl' | 'ceneo';

interface SupplyOffer {
  source: SupplySource;
  grossEur: number;
  netEur: number;
  shippingEur: number;
  /** Banka kur farkı: Amazon.de euro ile, amazon.pl ve Ceneo zloti ile ödeniyor */
  fxPct: number;
  buyable: boolean;
  /** Satıcı Amazon'un kendisi: alınamasa da piyasa fiyatını gösterir (üçüncü taraf ve iade fiyatı göstermez) */
  soldByAmazon: boolean;
  /** Ceneo'da teklifi veren mağaza (allegro.pl, mediaexpert.pl …) */
  shop?: string | null;
  /** Ceneo teklifi piyasanın çok üstünde (SOURCING.outlierRatio): yanlış okuma sayılır, maliyete girmez */
  outlier?: boolean;
}

/** En erken teslim ya da stok yazısındaki kargo süresi Ozon'un gönderim süresini kaçırıyor (HF3531/01: 6–7 miesięcy, teslim tarihi boş) */
const deliversLate = (deliveryText: string | null, availability: string | null, scannedAt: Date | null) =>
  Math.max(deliveryDays(deliveryText, scannedAt) ?? 0, dispatchDays(availability, scannedAt) ?? 0) > PRICING.maxDeliveryDays;

/** Ürünün Ceneo seçimine girdileri; maliyet hesabı ve /ceneo-kontrol aynısını kullanır */
export const ceneoPickInput = (src: ProductSource) => ({
  offers: (Array.isArray(src.ceneoOffers) ? src.ceneoOffers : []) as unknown as CeneoOffer[],
  brand: src.ozonBrand,
  codes: [src.offerId, src.ceneoMatchedCode, src.ozonPartNumber],
  rejected: (Array.isArray(src.ceneoRejectedOffers) ? src.ceneoRejectedOffers : []) as unknown as RejectedOffer[],
  /** Doğrudan amazon.pl kanalında fiyat var; supplyOffers'taki kanal koşuluyla aynı */
  directAmazonPl: !!(src.asin && src.plPricePln),
});

/**
 * Maliyetin kullandığı Ceneo teklifi; supplyOffers ve /ceneo-kontrol'ün "Seçilen" işareti bunu kullanır, ayrışamazlar.
 * Doğrudan amazon.pl kanalı varsa Ceneo'daki amazon.pl teklifi sayılmaz (kural offerSkip'te), sıradaki teklif geçerli olur: tarama
 * günlük, teslim tarihini ve satıcıyı görüyor; Ceneo haftalık ve ikisine de kör. Doğrudan fiyat yoksa teklif kalır. Tarama yine hepsini saklar.
 */
export function pickCeneoOffer(src: ProductSource) {
  const { offers, brand, codes, rejected, directAmazonPl } = ceneoPickInput(src);
  return pickBestOffer(offers, brand, codes, rejected, directAmazonPl);
}

/** Ürünün Amazon.de ve amazon.pl teklifleri (fiyatı olanlar) */
function supplyOffers(src: ProductSource | undefined, eurPln: number): SupplyOffer[] {
  if (!src) return [];
  const out: SupplyOffer[] = [];
  if (src.asin && src.priceGrossEur) {
    // Polonya'daki depoya kesilen fatura %23 KDV'li (6/6 fatura: KDV hariç × 1,23 + kargo). Sayfadaki KDV dahil fiyat
    // çoğu üründe %19'lu, bir kısmında zaten %23'lü (2026-11-02: 441 / 142 ürün); bu yüzden hesap KDV hariç fiyattan.
    const netEur = src.priceNetEur ?? src.priceGrossEur / (1 + PRICING.deVatRate);
    out.push({
      source: 'amazon-de',
      grossEur: netEur * (1 + PRICING.plVatRate),
      netEur,
      shippingEur: PRICING.amazonShippingEur,
      fxPct: PRICING.bankFxPct.EUR,
      buyable: !!(src.inStock && src.soldByAmazon) && !deliversLate(src.deliveryText, src.availability, src.checkedAt),
      soldByAmazon: !!src.soldByAmazon,
    });
  }
  if (src.asin && src.plPricePln) {
    const grossEur = src.plPricePln / eurPln;
    // Aynı üründen birkaç adet alınca tarama 7-12 gün sepet görmüyor: fiyat ve satıcı Amazon duruyor, stok ve teslimat
    // yazısı boş; sonra kendiliğinden dönüyor (2026-10: 929001215261, CA6903/22, QP1924/30; QP o günlerde iki kez alındı).
    // Gerçek stoksuzlukta "Obecnie niedostępny" yazar, fiyat da olmaz.
    const cartHidden = !src.plInStock && !!src.plSoldByAmazon && !src.plAvailability;
    const freeShipping = /darmowa/i.test(src.plDeliveryText ?? '') || (cartHidden && src.plPricePln >= PRICING.plFreeShippingPln);
    out.push({
      source: 'amazon-pl',
      grossEur,
      netEur: grossEur / (1 + PRICING.plVatRate),
      shippingEur: freeShipping ? 0 : PRICING.amazonShippingEur,
      fxPct: PRICING.bankFxPct.PLN,
      buyable: (!!(src.plInStock && src.plSoldByAmazon) && !deliversLate(src.plDeliveryText, src.plAvailability, src.plCheckedAt)) || cartHidden,
      soldByAmazon: !!src.plSoldByAmazon,
    });
  }
  // Ceneo: yalnız eşleşmesi kesin ya da onaylı ürün; teklifler Polonya'daki depoya kargo dahil (Allegro 0, Smart)
  const ceneo = src.ceneoStatus === 'EXACT' || src.ceneoStatus === 'MANUAL' ? pickCeneoOffer(src) : null;
  if (ceneo) {
    const grossEur = ceneo.best.pricePln / eurPln;
    const shippingEur = (ceneo.best.totalPln - ceneo.best.pricePln) / eurPln;
    // Tarama okuduğunu yazar (kullanıcı kararı, 2026-10-26), sağlama burada. Kıyas Amazon'un kendi sattığı fiyat: geç teslim
    // yüzünden alınamasa da piyasayı gösterir, iade ve üçüncü taraf fiyatı göstermez (KI150D10: iade 20 €, yeni 47 €)
    // Amazon'un sattığı fiyat yoksa kıyas yok: sayfadaki öteki teklifler güvenilir kıyas değil (IT3480E1: 1,5 yıldızlı başka ilan)
    const amazon = out.filter((o) => o.soldByAmazon).map((o) => o.grossEur + o.shippingEur);
    const outlier = grossEur + shippingEur > Math.min(...amazon) * SOURCING.outlierRatio;
    out.push({
      source: 'ceneo',
      grossEur,
      netEur: grossEur / (1 + PRICING.plVatRate),
      shippingEur,
      fxPct: PRICING.bankFxPct.PLN,
      buyable: !outlier,
      soldByAmazon: false,
      shop: ceneo.best.shop,
      outlier,
    });
  }
  return out;
}

/**
 * Depoya en ucuz gelen alınabilir kanal (banka kur farkı dahil). Hiçbiri alınamıyorsa maliyet yalnız tahmindir (buyable false):
 * piyasa dışı kanal çıkar, kalanlardan Amazon'un kendi sattığı en ucuz kanal, o da yoksa en ucuz kanal (KI150D10: iade 20 €, yeni 47 €).
 */
export function pickSupply(src: ProductSource | undefined, eurPln: number, vatMode: 'gross' | 'net' = PRICING.vatMode) {
  const priceOf = (o: SupplyOffer) => (vatMode === 'net' ? o.netEur : o.grossEur);
  const offers = supplyOffers(src, eurPln);
  const landed = (o: SupplyOffer) => (priceOf(o) + o.shippingEur) * (1 + o.fxPct);
  const cheapest = (list: SupplyOffer[]) => list.sort((a, b) => landed(a) - landed(b))[0];
  const usable = offers.filter((o) => !o.outlier);
  const chosen = cheapest(offers.filter((o) => o.buyable)) ?? cheapest(usable.filter((o) => o.soldByAmazon)) ?? cheapest(usable) ?? null;
  return { offers, chosen, priceOf, purchaseEur: chosen ? priceOf(chosen) : null };
}

export interface Proposal {
  productId: string;
  offerId: string;
  name: string | null;
  brand: string | null;
  image: string | null;
  sku: string | null;
  asin: string | null;
  ceneoId: string | null;
  asinStatus: string;
  /** Herhangi bir kanaldan şu an alınabilir mi (stokta, satıcı Amazon, fiyat var, teslimi geç değil) */
  buyable: boolean;
  /** Maliyetin dayandığı kanal: alınabilenlerden en ucuzu; hiçbiri alınamıyorsa piyasa dışı olmayanlardan Amazon'un sattığı en ucuz kanal, o da yoksa en ucuz kanal */
  source: SupplySource | null;
  /** Seçilen kanaldaki alış fiyatı (vatMode'a göre KDV dahil/hariç, €) */
  purchaseEur: number | null;
  /** Karşılaştırma için kanalların fiyatı (vatMode'a göre, €); alınamıyorsa buyable false */
  channels: { source: SupplySource; eur: number; shippingEur: number; buyable: boolean; shop?: string | null; outlier?: boolean }[];
  weightG: number;
  weightSource: WeightSource;
  weightCheck: boolean;
  /** Kart ağırlığına güvenlik payı eklendi (PRICING.cardWeightSafePct): rakiple fark yetince %10 yerine %15 kutu payı */
  weightPadded?: boolean;
  landedUsd: number | null;
  ozonShippingUsd: number | null;
  depotUsd: number | null;
  /** Satıştan tavansız kesilen oranlar (komisyon + acquiring + aracılık) */
  feePct: number;
  /** Platform hizmeti oranı ve gönderi başına tavanı ($; null = tavansız) */
  platformPct: number;
  platformCapUsd: number | null;
  currentPrice: number;
  currentOldPrice: number;
  /** Kartın Ozon'daki min_price'ı; kampanyadan çıkış fiyatının alt sınırı (exitPriceOf, campaign.ts) */
  minPrice: number;
  /** Müşterinin gördüğü fiyat (kampanya/indirim sonrası) */
  customerPrice: number;
  currentProfit: number | null;
  currentMargin: number | null;
  rivalUsd: number | null;
  /** Ozon'un kendi endeksi (bizim fiyat ÷ en ucuz rakip, vitrin kuruyla); > 1 = rakipten pahalıyız. Saatler gecikebilir. */
  ozonIndex: number | null;
  /** factor: Ozon'un bu ürünün endeksinde kullandığı oran (storefrontFactorFor) */
  rival: { price: number; rubPerUsd: number; factor: number } | null;
  rule: PriceRule | null;
  newPrice: number | null;
  newOldPrice: number | null;
  newMinPrice: number | null;
  newProfit: number | null;
  newMargin: number | null;
  targetPrice: number | null;
  floorPrice: number | null;
  /** Rakibin 11 ₽ altı (tam dolar); rakip yoksa null */
  rivalTarget: number | null;
  /** Kural fiyatı 750 € ihracat sınırını aştığı için sınırın hemen altına çekildi */
  exportCapped: boolean;
  stock: number;
  stockAction: StockAction;
  /** Fiyat değişikliği önerilmiyorsa nedeni */
  skipReason: string | null;
}

interface V5Item {
  product_id: number;
  offer_id: string;
  commissions: { sales_percent_rfbs: number };
  price: { price: string | number; old_price: string | number; marketing_seller_price: string | number; min_price: string | number };
  price_indexes?: { ozon_index_data?: { min_price: number; min_price_in_seller: number; price_index_value?: number } };
}

async function loadOzonPrices() {
  const headers = getOzonHeaders(STORE);
  const items: V5Item[] = [];
  let cursor = '';
  for (;;) {
    const res = await ozonFetch<{ items: V5Item[]; cursor: string }>(
      '/v5/product/info/prices',
      { filter: { visibility: 'ALL' }, limit: 1000, cursor },
      headers
    );
    items.push(...res.items);
    if (!res.cursor || res.items.length < 1000) break;
    cursor = res.cursor;
  }
  return items;
}

async function loadStocks(productIds: string[]) {
  const headers = getOzonHeaders(STORE);
  const stock = new Map<string, number>();
  let cursor = '';
  for (;;) {
    const res = await ozonFetch<{ items: { product_id: number; stocks: { present: number }[] }[]; cursor: string }>(
      '/v4/product/info/stocks',
      { filter: { product_id: productIds, visibility: 'ALL' }, limit: 1000, cursor },
      headers
    );
    for (const i of res.items) stock.set(String(i.product_id), i.stocks.reduce((s, x) => s + (x.present || 0), 0));
    if (!res.cursor || res.items.length < 1000) break;
    cursor = res.cursor;
  }
  return stock;
}

/** Ozon kartındaki paketli ağırlık (g) — yalnız Amazon ağırlığı yoksa yedek olarak kullanılır. */
async function loadCardWeights() {
  const headers = getOzonHeaders(STORE);
  const weights = new Map<string, number>();
  let last_id = '';
  for (;;) {
    const res = await ozonFetch<{ result: { id: number; weight: number; weight_unit: string }[]; last_id: string }>(
      '/v4/product/info/attributes',
      { filter: { visibility: 'ALL' }, limit: 1000, last_id },
      headers
    );
    for (const p of res.result) weights.set(String(p.id), p.weight_unit === 'kg' ? p.weight * 1000 : p.weight);
    if (!res.last_id || res.result.length < 1000) break;
    last_id = res.last_id;
  }
  return weights;
}

/**
 * Daha önce gönderilmiş ürünlerin gerçek kargo ağırlığı (offer_id → g): Ozon'un teslim edilmiş siparişte kestiği
 * kargo bedelinden (sipariş kârındaki tahakkuk) kademe sayısı bulunur, ağırlık = kademe × 500 g. Ozon LS'nin
 * ölçtüğü ağırlığı API'de vermiyor; kargo bedeli de yalnız teslimattan sonra tahakkuk ediyor.
 * Yalnız tek ürünlü siparişler. Ürün birden çok kez gittiyse en yüksek kademe: LS'nin paketi değişiyor
 * (Devil 27 bir gönderide 1 420 g, ötekinde 1 960 g ölçüldü). REAL_WEIGHT_MIN_G'nin altındaki ağırlık yok sayılır.
 */
async function loadRealShippingWeights() {
  const orders = await prisma.ozonOrder.findMany({
    where: { storeId: STORE, profitSource: 'ozon' },
    select: { productsJson: true, profitJson: true },
  });
  const weights = new Map<string, number>();
  for (const o of orders) {
    const products = (o.productsJson as { offer_id?: string; quantity?: number }[] | null) ?? [];
    const profit = o.profitJson as Partial<OrderProfitBreakdown> | null;
    const offerId = products[0]?.offer_id;
    if (products.length !== 1 || (products[0].quantity ?? 1) !== 1 || !offerId || !profit?.shippingUsd || !profit.eurUsd) continue;
    // Ozon kargoyu € × CBR EUR ile rubleye, rubleyi satıcı kuruyla (CBR USD × 1,005) dolara çeviriyor
    const shippingEur = (profit.shippingUsd * OZON_GLOBAL_FEES.saleRateFactor) / profit.eurUsd;
    let tiers = 1;
    for (let n = 2; n <= 62; n++) {
      const diff = (k: number) => Math.abs(calculateShippingCosts(k * 500).totalShipping - shippingEur);
      if (diff(n) < diff(tiers)) tiers = n;
    }
    if (tiers * 500 <= (REAL_WEIGHT_MIN_G[offerId] ?? 0)) continue;
    weights.set(offerId, Math.max(weights.get(offerId) ?? 0, tiers * 500));
  }
  return weights;
}

/** @param vatMode karşılaştırma için PRICING.vatMode'u ezer (ör. KDV kaydı sonrası tabloyu önceden görmek) */
export async function buildProposals(
  vatMode: 'gross' | 'net' = PRICING.vatMode
): Promise<{ proposals: Proposal[]; eurUsd: number; eurUsdDate: string; eurPln: number; vatMode: string }> {
  const [ecb, pln, cbr, ozon, sources, realWeights] = await Promise.all([
    getEcbEurUsd(),
    getEcbEurPln(),
    getCbrRates(new Date()),
    loadOzonPrices(),
    prisma.productSource.findMany({ where: { storeId: STORE, asinStatus: { not: 'ARCHIVED' } } }),
    loadRealShippingWeights(),
  ]);
  const byId = new Map(sources.map((s) => [s.ozonProductId, s]));
  const [stocks, cardWeights] = await Promise.all([loadStocks(ozon.map((i) => String(i.product_id))), loadCardWeights()]);
  // CBR alınamazsa platform hizmeti tavansız sayılır (temkinli)
  const platformPct = OZON_GLOBAL_FEES.platformPct;
  const platformCapUsd = platformCapUsdFor(cbr?.USD);

  const proposals = ozon.map((item): Proposal => {
    const src = byId.get(String(item.product_id));
    const currentPrice = Number(item.price.price) || 0;
    const customerPrice = Number(item.price.marketing_seller_price) || currentPrice;
    const feePct = (item.commissions.sales_percent_rfbs || 0) / 100 + PRICING.acquiringPct + OZON_GLOBAL_FEES.intermediaryPct;
    const idx = item.price_indexes?.ozon_index_data;
    const rival =
      idx && idx.min_price > 0 && idx.min_price_in_seller > 0
        ? {
            price: idx.min_price_in_seller,
            rubPerUsd: idx.min_price / idx.min_price_in_seller,
            factor: storefrontFactorFor(idx.price_index_value, customerPrice, idx.min_price_in_seller),
          }
        : null;

    const { offers, chosen, priceOf, purchaseEur } = pickSupply(src, pln.rate, vatMode);
    const buyable = !!chosen?.buyable;
    // Ceneo fiyatı piyasa dışı ve başka alınabilir kanal yok: gerçek maliyet bilinmiyor. Fiyat ve stok önerilmez, kart olduğu
    // gibi kalır. Yanlış okuma sonraki taramada düzelir; gerçek pahalı teklifte Amazon kanalı dönene ya da 2 katın altında teklif çıkana kadar sürer
    const outlierOnly = !buyable && offers.some((o) => o.outlier);
    const stock = stocks.get(String(item.product_id)) ?? 0;
    const stockAction: StockAction = outlierOnly ? 'keep' : !buyable && stock > 0 ? 'close' : buyable && stock === 0 ? 'open' : 'keep';
    const w = shippingWeight({
      amzItemG: src?.amzItemWeightG,
      amzPackageG: src?.amzPackageWeightG,
      researchedPackageG: src?.researchedPackageWeightG,
      icecatPackageG: src?.icecatPackageWeightG,
      ozonCardG: cardWeights.get(String(item.product_id)),
      realG: realWeights.get(item.offer_id),
    });

    const base: Proposal = {
      productId: String(item.product_id),
      offerId: item.offer_id,
      name: src?.ozonName ?? null,
      brand: src?.ozonBrand ?? null,
      image: src?.ozonImage ?? null,
      sku: src?.sku ?? null,
      asin: src?.asin ?? null,
      ceneoId: src?.ceneoProductId ?? null,
      asinStatus: src?.asinStatus ?? 'MISSING',
      buyable,
      source: chosen?.source ?? null,
      purchaseEur,
      channels: offers.map((o) => ({ source: o.source, eur: priceOf(o), shippingEur: o.shippingEur, buyable: o.buyable, shop: o.shop ?? null, outlier: !!o.outlier })),
      weightG: w.grams,
      weightSource: w.source,
      weightCheck: w.check,
      landedUsd: null,
      ozonShippingUsd: null,
      depotUsd: null,
      feePct,
      platformPct,
      platformCapUsd,
      currentPrice,
      currentOldPrice: Number(item.price.old_price) || 0,
      minPrice: Number(item.price.min_price) || 0,
      customerPrice,
      currentProfit: null,
      currentMargin: null,
      rivalUsd: rival?.price ?? null,
      ozonIndex: idx?.price_index_value && idx.price_index_value > 0 ? idx.price_index_value : null,
      rival,
      rule: null,
      newPrice: null,
      newOldPrice: null,
      newMinPrice: null,
      newProfit: null,
      newMargin: null,
      targetPrice: null,
      floorPrice: null,
      rivalTarget: null,
      exportCapped: false,
      stock,
      stockAction,
      skipReason: null,
    };

    if (outlierOnly) return { ...base, skipReason: 'Ceneo fiyatı piyasa dışı, kontrol et' };
    if (!chosen || purchaseEur == null) return { ...base, skipReason: src?.asin ? 'Amazon.de / .pl / Ceneo fiyatı yok' : 'ASIN yok' };
    if (!w.grams) return { ...base, skipReason: 'Ağırlık bilinmiyor' };

    const costFor = (weightG: number) =>
      costBase({ purchaseEur, shippingEur: chosen.shippingEur, fxPct: chosen.fxPct, weightG, eurUsd: ecb.rate, feePct, platformPct, platformCapUsd });
    const decide = (cost: CostBase) => decidePrice(cost, rival?.price ?? null, rival?.rubPerUsd ?? null, chosen.netEur * ecb.rate, rival?.factor);
    let c = costFor(w.grams);
    let d = decide(c);
    // Kaynaksız kart ağırlığı: kutu payı %15 sayılınca fiyat hâlâ rakibi yeniyorsa (rakibin altında) o maliyet kullanılır
    if (w.source === 'ozon-card' && rival) {
      const paddedG = Math.round((w.grams / (1 + PRICING.cardWeightPct)) * (1 + PRICING.cardWeightSafePct));
      const cp = costFor(paddedG);
      const dp = decide(cp);
      if ((dp.rule === 'rival' || dp.rule === 'rival-cap') && dp.rivalTarget != null && dp.price <= dp.rivalTarget) {
        [c, d] = [cp, dp];
        base.weightG = paddedG;
        base.weightPadded = true;
      }
    }
    const current = profitAt(customerPrice, c);
    const costs = {
      landedUsd: c.landedUsd,
      ozonShippingUsd: c.ozonShippingUsd,
      depotUsd: c.depotUsd,
      currentProfit: current.profit,
      currentMargin: current.margin,
    };
    // Satış fiyatı 750 €'yu geçemez (ihracat sınırı): kural fiyatı aşıyorsa sınırın hemen altına çekilir; orada asgari
    // kâr kalmıyorsa fiyat önerilmez. Kampanya ajanı (scripts/kampanya_yeni_kart.mjs) da aynı sınırı uygular.
    const exportLimitUsd = Math.floor((PRICING.exportLimitEur - 1) * ecb.rate);
    const exportCapped = d.price > exportLimitUsd;
    if (exportCapped) {
      if (exportLimitUsd < d.floorPrice)
        // Sınırın altında kâr yok: alınabilse de stok açılmaz (2026-10-12, EP5544/50 ve ADD6921DG/10 kapatıldı)
        return {
          ...base,
          ...costs,
          floorPrice: d.floorPrice,
          stockAction: stock > 0 ? 'close' : 'keep',
          skipReason: `750 € ihracat sınırında kâr yok (asgari ${d.floorPrice} $)`,
        };
      d = { ...d, price: exportLimitUsd, oldPrice: Math.round(exportLimitUsd * PRICING.oldPriceMultiplier) };
    }
    const next = profitAt(d.price, c);
    return {
      ...base,
      ...costs,
      exportCapped,
      rule: d.rule,
      newPrice: d.price,
      newOldPrice: d.oldPrice,
      newMinPrice: d.minPrice,
      newProfit: next.profit,
      newMargin: next.margin,
      targetPrice: d.targetPrice,
      floorPrice: d.floorPrice,
      rivalTarget: d.rivalTarget,
    };
  });

  return { proposals, eurUsd: ecb.rate, eurUsdDate: ecb.date, eurPln: pln.rate, vatMode };
}
