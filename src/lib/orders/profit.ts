import type { ArbitrageOrder, OzonOrder, Prisma, ProductSource } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { calculateFulfillmentCosts, calculateShippingCosts } from '@/lib/calculator/profitCalculator';
import { getCbrRates, type CbrRates } from '@/lib/fx/cbr';
import { getTryRate, getUsdTryMid } from '@/lib/fx/evds';
import { getOzonHeaders, ozonFetch } from '@/lib/ozon/gate';
import { isEstimatedParcel } from '@/lib/fulfillment/parcel';
import { OZON_GLOBAL_FEES, PRICING, ruVatRateAt, ruVatScheduleFor, shippingWeight, type WeightSource } from '@/lib/pricing/rules';

/**
 * Sipariş kârı (Avrupa mağazası, store1).
 *
 *   ödeme $   = satış $ − Ozon kesintileri $
 *   net kâr $ = ödeme $ − LS depo ücreti $ − alış $
 *   net kâr ₺ = ödeme ₺ (ödeme günü / güncel TCMB orta kuru) − alış ₺ (karttan çekilen gerçek ₺) − LS depo ₺
 *
 * Alış: karttan çekilen gerçek ₺ (`buyPrice`) girildiyse her zaman önceliklidir; alış günü (`purchaseDate`,
 * yoksa sipariş günü) TCMB kuruyla dolara çevrilir. Henüz yalnız sitedeki döviz tutarı (`sourcePrice`, €/zł)
 * girildiyse o tutar alış günü TCMB kuru ve banka kur farkı (`PRICING.bankFxPct`) ile çevrilir. Muhasebe
 * alışı ₺ olarak `buyPriceTry`'dan okur; o alan yalnız karttan çekilen ₺ alıştan yazılır.
 *
 * Ozon kesintileri:
 *  - Tahakkuk ettiyse (teslimattan sonra, `/v1/finance/accrual/postings`) Ozon'un gerçek tutarları.
 *    Ruble tutarlar siparişin kendi kuruyla (satıcı fiyatı ₽ ÷ satıcı fiyatı $) dolara çevrilir.
 *  - Etmediyse tarifeden tahmin: komisyon + platform hizmeti (%2, en fazla 200 ₽) + aracılık (%0,33) satış
 *    fiyatından, kargo LS Economy PL tarifesinden (10,30 € + 2,50 € × başlanan her 500 g). Tarifeyi LS teyit etti.
 *    Ruble tavanı ve kargo, Ozon'un yaptığı gibi sipariş günündeki CBR kuruyla çevrilir (src/lib/fx/cbr.ts).
 * Aracı banka (acquiring) gönderiye değil sipariş numarasına, sipariş günü kesilir; o günün tahakkuklarından
 * bulunur. Bulunamazsa fiyat önerisindeki oran (PRICING.acquiringPct, %1,5) varsayılır; gerçekte ödeme yöntemine
 * göre değişiyor: СБП %0,49 (42703766-0246), Ozon Bank %1,90 (18047692-0554), müşterinin ödediği tutardan.
 * LS depo ücreti (kabul + sevk + paket) LS'nin aylık faturasıyla gelir, Ozon'da görünmez; hep tahmindir.
 * Ozon ödemesinin ₺ karşılığı aracı kuruluşun kullandığı TCMB USD alış-satış ortalamasıyla (ödeme günü geçtiyse
 * o günün, gelmediyse bugünün kuru) hesaplanır.
 */

/** Gönderi tahakkuk tipleri (`/v1/finance/accrual/postings`) */
const ACCRUAL = { delivery: 67, sale: 69, intermediary: 122, platform: 123 } as const;
/** Aracı banka (Эквайринг). Gönderiye değil sipariş numarasına, sipariş günü yazılır (`/v1/finance/accrual/by-day`). */
const ACQUIRING_TYPE = 1;

/** Kesintisi tahakkuk etmemiş sipariş Ozon'a en fazla bu sıklıkla sorulur. */
const PROFIT_RECHECK_MS = 6 * 60 * 60 * 1000;

export type ProfitSource = 'ozon' | 'estimate';

export interface OrderProfitBreakdown {
  saleUsd: number;
  commissionUsd: number;
  /** Platform hizmeti + aracılık */
  ozonServicesUsd: number;
  shippingUsd: number;
  /** Tahakkukta ayrıca tanınmayan diğer Ozon kalemleri (iade, düzeltme vb.) */
  otherOzonUsd: number;
  /** Aracı banka (acquiring) */
  acquiringUsd: number;
  /** Ozon'un kestiği aracı banka tutarı (₽); bulunamadıysa null ve acquiringUsd tahmindir */
  acquiringRub: number | null;
  depotUsd: number;
  /** Alışın ₺ karşılığı: ₺ girildiyse kendisi, döviz girildiyse buyUsd × USD/TRY */
  buyTry: number;
  buyUsd: number;
  /** Alış dövizden hesaplandıysa sitede ödenen tutar; ₺'den hesaplandıysa null */
  buyOriginal?: { amount: number; currency: 'EUR' | 'PLN'; fxPct: number } | null;
  netProfitUsd: number;
  netProfitTry: number;
  /** Kargo ve depo ücretinin dayandığı paketli ağırlık; bilinmiyorsa ikisi de 0 */
  weightG: number | null;
  weightSource: WeightSource | 'ls-order' | null;
  usdTry: number;
  eurUsd: number;
  /** Sipariş kurlarının ait olduğu gün (YYYY-MM-DD) */
  rateDate: string;
  /** Alış çevriminde kullanılan USD/TRY kuru ve günü (alış farklı günde yapıldıysa rateDate'ten ayrılır) */
  buyUsdTry?: number;
  buyRateDate?: string;
  /** Ozon ödemesinin ₺ çevriminde kullanılan TCMB orta kuru ve günü */
  payoutUsdTry?: number;
  payoutRateDate?: string;
  /** Tahakkuktan: Ozon'un bu sipariş için kullandığı ₽/$ */
  ozonRubPerUsd: number | null;
  /** Satışın tahakkuk (teslim) günü, YYYY-MM-DD; Ozon ödeme gününü bundan belirler. Tahminde null. */
  saleAccrualDate?: string | null;
}

export type Accrual = {
  type_id: number;
  accrued: { amount: string };
  accrual_date?: string;
  seller_price?: { amount: string } | null;
};

interface OrderProduct {
  sku?: number | string;
  offer_id?: string;
  price?: string | number;
  quantity?: number;
  /** Ozon kartının paketli ağırlığı (kg), v4 gönderi listesinden */
  weight?: number | string;
}

interface FinancialProduct {
  price?: number;
  quantity?: number;
  commission_percent?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pad2 = (n: number) => String(n).padStart(2, '0');

/** Moskova/Türkiye saatine (UTC+3) göre bugün, YYYY-MM-DD */
export const todayMsk = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);

/** Teslim (tahakkuk) günü → Ozon ödeme günü: 1–15 → aynı ayın 25'i, 16–son → sonraki ayın 15'i. */
export function payDateOf(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  if (d <= 15) return `${y}-${pad2(m)}-25`;
  return new Date(Date.UTC(y, m, 15)).toISOString().slice(0, 10);
}

/** Siparişin TL ödemesi için kullanılacak kur günü: ödeme günü geçtiyse o gün, gelmediyse ya da teslim edilmediyse bugün. */
export function payoutRateDayFor(saleAccrualDate: string | null | undefined, today = todayMsk()): string {
  const payDate = saleAccrualDate ? payDateOf(saleAccrualDate) : null;
  return payDate && payDate <= today ? payDate : today;
}

/** Gün (YYYY-MM-DD) → TCMB USD döviz alış-satış ortalaması (çağrı içi bellekli). */
export function createUsdTryMidLookup() {
  const memo = new Map<string, Promise<{ rate: number; rateDate: string } | null>>();
  return (day: string) => {
    if (!memo.has(day)) {
      memo.set(
        day,
        getUsdTryMid(new Date(`${day}T12:00:00Z`))
          .then((fx) => (fx ? { rate: fx.rate, rateDate: fx.rateDate.toISOString().slice(0, 10) } : null))
          .catch(() => null)
      );
    }
    return memo.get(day)!;
  };
}

export interface OrderTryBreakdown {
  payDate: string | null;
  payoutUsd: number;
  payoutTry: number | null;
  buyTry: number | null;
  depotTry: number | null;
  netProfitTry: number | null;
}

/**
 * Siparişin TL ödeme ve net kâr hesabı (Kâr ve Ödeme, Dashboard ve Siparişler ortak kullanır):
 *   ödeme $   = satış − komisyon − platform ve aracılık − lojistik − diğer Ozon kalemleri − aracı banka
 *   ödeme ₺   = ödeme $ × TCMB döviz alış-satış ortalaması (ödeme günü geçtiyse o gün, gelmediyse bugün)
 *   LS payı ₺ = LS depo ücreti $ × aynı kur
 *   alış ₺    = karttan çekilen gerçek ₺ (`cardBuyPrice`); girilmediyse €/zł alışın ₺ karşılığı (`b.buyTry`)
 *   net kâr ₺ = ödeme ₺ − alış ₺ − LS payı ₺
 */
export function computeOrderTryBreakdown(
  b: Pick<
    OrderProfitBreakdown,
    'saleUsd' | 'commissionUsd' | 'ozonServicesUsd' | 'shippingUsd' | 'otherOzonUsd' | 'acquiringUsd' | 'depotUsd' | 'buyTry'
  >,
  {
    cardBuyPrice,
    saleAccrualDate,
    payoutUsdTry,
  }: {
    cardBuyPrice?: number | null;
    saleAccrualDate?: string | null;
    payoutUsdTry: number | null;
  }
): OrderTryBreakdown {
  const payoutUsd = round2(
    b.saleUsd - b.commissionUsd - b.ozonServicesUsd - b.shippingUsd - b.otherOzonUsd - b.acquiringUsd
  );
  const payDate = saleAccrualDate ? payDateOf(saleAccrualDate) : null;
  const buyTry =
    Number(cardBuyPrice) > 0 ? round2(Number(cardBuyPrice)) : b.buyTry > 0 ? round2(b.buyTry) : null;
  const payoutTry = payoutUsdTry ? round2(payoutUsd * payoutUsdTry) : null;
  const depotTry = payoutUsdTry ? round2(b.depotUsd * payoutUsdTry) : null;
  const netProfitTry =
    payoutTry !== null && buyTry !== null && depotTry !== null ? round2(payoutTry - buyTry - depotTry) : null;
  return { payDate, payoutUsd, payoutTry, buyTry, depotTry, netProfitTry };
}

export async function fetchAccruals(postingNumbers: string[]): Promise<Map<string, Accrual[]>> {
  const out = new Map<string, Accrual[]>();
  const headers = getOzonHeaders('store1');
  for (let i = 0; i < postingNumbers.length; i += 200) {
    const res = await ozonFetch<{ posting_accruals?: { posting_number: string; accruals: Accrual[] }[] }>(
      '/v1/finance/accrual/postings',
      { posting_numbers: postingNumbers.slice(i, i + 200) },
      headers
    );
    for (const p of res.posting_accruals ?? []) out.set(p.posting_number, p.accruals ?? []);
  }
  return out;
}

interface ByDayAccrual {
  unit_number?: string;
  item_fees?: { fees?: { sku: number; fees?: { type_id: number; accrued: { amount: string } }[] }[] } | null;
}

/** Sipariş numarası → SKU bazında aracı banka kesintileri (₽, pozitif), verilen günlerin tahakkuklarından. */
async function fetchAcquiring(days: string[]): Promise<Map<string, { sku: number; rub: number }[]>> {
  const out = new Map<string, { sku: number; rub: number }[]>();
  const headers = getOzonHeaders('store1');
  for (const date of days) {
    let lastId = '';
    do {
      const res = await ozonFetch<{ accruals?: ByDayAccrual[]; last_id?: string }>(
        '/v1/finance/accrual/by-day',
        { date, last_id: lastId },
        headers
      );
      for (const a of res.accruals ?? []) {
        if (!a.unit_number) continue;
        for (const item of a.item_fees?.fees ?? []) {
          for (const fee of item.fees ?? []) {
            if (fee.type_id !== ACQUIRING_TYPE) continue;
            const list = out.get(a.unit_number) ?? [];
            list.push({ sku: Number(item.sku), rub: -Number(fee.accrued.amount) });
            out.set(a.unit_number, list);
          }
        }
      }
      lastId = res.last_id ?? '';
    } while (lastId);
  }
  return out;
}

/** "42703766-0246-1" → "42703766-0246" */
const orderNumberOf = (postingNumber: string) => postingNumber.replace(/-\d+$/, '');

/** Siparişin Moskova günü ve ertesi gün (tahakkuk gece yarısını geçebilir), YYYY-MM-DD */
function acquiringDays(date: Date): string[] {
  const msk = new Date(date.getTime() + 3 * 3600 * 1000);
  return [msk, new Date(msk.getTime() + 86_400_000)].map((d) => d.toISOString().slice(0, 10));
}

interface OrderRates {
  usdTry: number;
  /** TCMB çapraz kuru; CBR alınamazsa kargo bununla çevrilir */
  eurUsd: number;
  /** TCMB zł ÷ USD; zł kuru alınamazsa null (yalnız zł alışında gerekir) */
  plnUsd: number | null;
  rateDate: string;
  /** Sipariş günündeki CBR kurları (₽); alınamazsa null */
  cbr: CbrRates | null;
}

/** Sipariş günündeki TCMB ve CBR kurları; aynı gün için bir kez sorulur. CBR alınamazsa hesap TCMB ile sürer. */
async function ratesFor(date: Date, memo: Map<string, Promise<OrderRates>>) {
  const key = date.toISOString().slice(0, 10);
  if (!memo.has(key)) {
    memo.set(
      key,
      Promise.all([
        getTryRate('USD', date),
        getTryRate('EUR', date),
        getTryRate('PLN', date).catch(() => null),
        getCbrRates(date).catch(() => null),
      ]).then(([usd, eur, pln, cbr]) => {
        if (!usd || !eur) throw new Error(`${key} için TCMB kuru bulunamadı.`);
        return {
          usdTry: usd.rate,
          eurUsd: eur.rate / usd.rate,
          plnUsd: pln ? pln.rate / usd.rate : null,
          rateDate: usd.rateDate.toISOString().slice(0, 10),
          cbr,
        };
      })
    );
  }
  return memo.get(key)!;
}

/**
 * Paketli ağırlık: ürünlerin tedarik kaydındaki ağırlığı (paket payıyla), yoksa LS'ye bildirilen ağırlık, o da yoksa
 * siparişteki Ozon kartı ağırlığı. Ağırlık bulunamazsa kargo ve depo 0 sayılır ve kâr şişer (QT2028, 2026-10-19).
 */
function orderWeight(
  products: OrderProduct[],
  sources: Map<string, ProductSource>,
  lsOrder: ArbitrageOrder | undefined
): { grams: number; source: OrderProfitBreakdown['weightSource'] } | null {
  const sum = (withCard: boolean) => {
    let total = 0;
    let source: WeightSource | null = null;
    for (const p of products) {
      const s = p.offer_id ? sources.get(p.offer_id) : undefined;
      const cardKg = Number(p.weight);
      const w = shippingWeight({
        amzItemG: s?.amzItemWeightG,
        amzPackageG: s?.amzPackageWeightG,
        researchedPackageG: s?.researchedPackageWeightG,
        icecatPackageG: s?.icecatPackageWeightG,
        ozonCardG: withCard && cardKg > 0 ? Math.round(cardKg * 1000) : null,
      });
      if (!w.grams) return null;
      total += w.grams * (p.quantity || 1);
      source = w.source;
    }
    return total > 0 ? { grams: total, source } : null;
  };
  const measuredLsWeight =
    lsOrder?.weightGr && !isEstimatedParcel(lsOrder)
      ? { grams: lsOrder.weightGr, source: 'ls-order' as const }
      : null;
  return sum(false) ?? measuredLsWeight ?? sum(true);
}

/** Alış maliyeti: karttan çekilen gerçek ₺ girildiyse her zaman önceliklidir; yoksa €/zł alıştan (kur farkıyla) hesaplanır. */
function purchaseCost(order: OzonOrder, buyRates: OrderRates) {
  const buyTry = Number(order.buyPrice) || 0;
  if (buyTry > 0) {
    return { usd: buyTry / buyRates.usdTry, try: buyTry, original: null };
  }
  const amount = Number(order.sourcePrice) || 0;
  const currency = order.sourceCurrency === 'PLN' ? 'PLN' : order.sourceCurrency === 'EUR' ? 'EUR' : null;
  if (amount > 0 && currency) {
    const toUsd = currency === 'EUR' ? buyRates.eurUsd : buyRates.plnUsd;
    if (!toUsd) throw new Error(`${buyRates.rateDate} için zł kuru bulunamadı.`);
    const fxPct = PRICING.bankFxPct[currency];
    const usd = amount * toUsd * (1 + fxPct);
    return { usd, try: usd * buyRates.usdTry, original: { amount, currency, fxPct } as const };
  }
  return { usd: 0, try: 0, original: null };
}

function computeProfit(
  order: OzonOrder,
  accruals: Accrual[] | undefined,
  weight: ReturnType<typeof orderWeight>,
  rates: OrderRates,
  buyRates: OrderRates,
  acquiringRub: number | null,
  payoutMidFor: (saleAccrualDate: string | null) => Promise<{ rate: number; rateDate: string } | null>
): Promise<{ breakdown: OrderProfitBreakdown; source: ProfitSource }> {
  return (async () => {
    const saleUsd = Number(order.totalPrice) || 0;
    const buy = purchaseCost(order, buyRates);
    const weightG = weight?.grams ?? null;
    const depotUsd = weightG ? calculateFulfillmentCosts(weightG).totalFulfillment * rates.eurUsd : 0;

    let commissionUsd: number;
    let ozonServicesUsd: number;
    let shippingUsd: number;
    let otherOzonUsd = 0;
    let ozonRubPerUsd: number | null = null;
    let source: ProfitSource = 'estimate';

    const list = accruals ?? [];
    const has = (id: number) => list.some((a) => a.type_id === id);
    const sellerRub = list
      .filter((a) => a.type_id === ACCRUAL.sale)
      .reduce((s, a) => s + Number(a.seller_price?.amount || 0), 0);

    if (has(ACCRUAL.sale) && has(ACCRUAL.delivery) && sellerRub > 0 && saleUsd > 0) {
      source = 'ozon';
      ozonRubPerUsd = sellerRub / saleUsd;
      const costUsd = (ids: number[] | null) =>
        list
          .filter((a) => (ids ? ids.includes(a.type_id) : !Object.values(ACCRUAL).includes(a.type_id as never)))
          .reduce((s, a) => s - Number(a.accrued.amount), 0) / ozonRubPerUsd!;
      commissionUsd = costUsd([ACCRUAL.sale]);
      shippingUsd = costUsd([ACCRUAL.delivery]);
      ozonServicesUsd = costUsd([ACCRUAL.platform, ACCRUAL.intermediary]);
      otherOzonUsd = costUsd(null);
    } else {
      const fin = (order.financialDataJson as { products?: FinancialProduct[] } | null)?.products ?? [];
      const commissionFromOzon = fin.reduce(
        (s, p) => s + ((Number(p.price) || 0) * (p.quantity || 1) * (Number(p.commission_percent) || 0)) / 100,
        0
      );
      commissionUsd = commissionFromOzon > 0 ? commissionFromOzon : saleUsd * OZON_GLOBAL_FEES.defaultCommissionPct;

      // Ozon'un çevrimi: kargo € × CBR EUR → ₽, ₽ → $ satıcı kuruyla (CBR USD × 1,005).
      ozonRubPerUsd = rates.cbr ? rates.cbr.USD * OZON_GLOBAL_FEES.saleRateFactor : null;
      const platformUsd = saleUsd * OZON_GLOBAL_FEES.platformPct;
      ozonServicesUsd =
        (ozonRubPerUsd ? Math.min(platformUsd, OZON_GLOBAL_FEES.platformCapRub / ozonRubPerUsd) : platformUsd) +
        saleUsd * OZON_GLOBAL_FEES.intermediaryPct;

      const tariffEur = weightG ? calculateShippingCosts(weightG).totalShipping : 0;
      shippingUsd = rates.cbr && ozonRubPerUsd ? (tariffEur * rates.cbr.EUR) / ozonRubPerUsd : tariffEur * rates.eurUsd;
      otherOzonUsd =
        saleUsd * ruVatRateAt(saleUsd, ruVatScheduleFor(rates.eurUsd, order.inProcessAt ?? order.createdAt, 'order'));
    }

    const acquiringUsd =
      acquiringRub !== null && ozonRubPerUsd ? acquiringRub / ozonRubPerUsd : saleUsd * PRICING.acquiringPct;

    const netProfitUsd =
      saleUsd - commissionUsd - ozonServicesUsd - shippingUsd - otherOzonUsd - acquiringUsd - depotUsd - buy.usd;

    const saleAccrualDate =
      source === 'ozon' ? (list.find((a) => a.type_id === ACCRUAL.sale)?.accrual_date?.slice(0, 10) ?? null) : null;
    const payoutMid = await payoutMidFor(saleAccrualDate);
    const effectivePayoutRate = payoutMid?.rate ?? rates.usdTry;
    const effectivePayoutRateDate = payoutMid?.rateDate ?? rates.rateDate;

    const usdItems = {
      saleUsd: round2(saleUsd),
      commissionUsd: round2(commissionUsd),
      ozonServicesUsd: round2(ozonServicesUsd),
      shippingUsd: round2(shippingUsd),
      otherOzonUsd: round2(otherOzonUsd),
      acquiringUsd: round2(acquiringUsd),
      depotUsd: round2(depotUsd),
      buyTry: round2(buy.try),
    };
    const tryBreakdown = computeOrderTryBreakdown(usdItems, {
      cardBuyPrice: order.buyPrice,
      saleAccrualDate,
      payoutUsdTry: effectivePayoutRate,
    });

    return {
      source,
      breakdown: {
        ...usdItems,
        acquiringRub: acquiringRub !== null && ozonRubPerUsd ? round2(acquiringRub) : null,
        buyUsd: round2(buy.usd),
        buyOriginal: buy.original,
        netProfitUsd: round2(netProfitUsd),
        netProfitTry: tryBreakdown.netProfitTry ?? round2(netProfitUsd * rates.usdTry),
        weightG,
        weightSource: weight?.source ?? null,
        usdTry: rates.usdTry,
        eurUsd: Math.round(rates.eurUsd * 1e4) / 1e4,
        rateDate: rates.rateDate,
        buyUsdTry: buyRates.usdTry,
        buyRateDate: buyRates.rateDate,
        payoutUsdTry: Math.round(effectivePayoutRate * 1e4) / 1e4,
        payoutRateDate: effectivePayoutRateDate,
        ozonRubPerUsd: ozonRubPerUsd ? Math.round(ozonRubPerUsd * 1e4) / 1e4 : null,
        saleAccrualDate,
      },
    };
  })();
}

/**
 * Alış fiyatı girilmiş siparişlerin kârını yeniden hesaplayıp yazar. `checkOzon` ise önce Ozon'a
 * tahakkuk sorulur; gelmişse kâr kesinleşir ('ozon') ve bir daha sorulmaz.
 * Kuru alınamayan sipariş atlanır (eski değeri yerinde kalır), sonraki turda yeniden denenir.
 * Dönen sayı güncellenen sipariş adedidir.
 */
export async function recalcOrderProfits(orders: OzonOrder[], { checkOzon }: { checkOzon: boolean }): Promise<number> {
  const targets = orders.filter(
    (o) => (Number(o.buyPrice) > 0 || Number(o.sourcePrice) > 0) && Number(o.totalPrice) > 0 && o.currency === 'USD'
  );
  if (targets.length === 0) return 0;

  const toCheck = checkOzon ? targets.filter((o) => o.status !== 'cancelled').map((o) => o.postingNumber) : [];
  let accruals = new Map<string, Accrual[]>();
  let checkedAt: Date | undefined;
  if (toCheck.length) {
    try {
      accruals = await fetchAccruals(toCheck);
      checkedAt = new Date();
    } catch (err) {
      // Ozon'a ulaşılamazsa tahminle devam edilir; işaret konmadığı için sonraki turda yeniden sorulur.
      console.warn('[Kâr] Ozon tahakkukları alınamadı:', err instanceof Error ? err.message : err);
    }
  }

  // Aracı banka sipariş günü kesilir ve değişmez: bir kez bulunduysa önceki dökümden alınır.
  const knownAcquiring = (o: OzonOrder) => (o.profitJson as Partial<OrderProfitBreakdown> | null)?.acquiringRub ?? null;
  let acquiring = new Map<string, { sku: number; rub: number }[]>();
  if (checkedAt) {
    const days = [
      ...new Set(
        targets
          .filter((o) => o.status !== 'cancelled' && knownAcquiring(o) === null)
          .flatMap((o) => acquiringDays(o.inProcessAt ?? o.createdAt))
      ),
    ];
    try {
      if (days.length) acquiring = await fetchAcquiring(days);
    } catch (err) {
      console.warn('[Kâr] Aracı banka tahakkukları alınamadı:', err instanceof Error ? err.message : err);
    }
  }
  const acquiringFor = (o: OzonOrder): number | null => {
    const known = knownAcquiring(o);
    if (known !== null) return known;
    const skus = new Set(((o.productsJson as OrderProduct[] | null) ?? []).map((p) => Number(p.sku)));
    const fees = (acquiring.get(orderNumberOf(o.postingNumber)) ?? []).filter((f) => skus.has(f.sku));
    return fees.length ? fees.reduce((s, f) => s + f.rub, 0) : null;
  };

  const offerIds = [
    ...new Set(targets.flatMap((o) => ((o.productsJson as OrderProduct[] | null) ?? []).map((p) => p.offer_id).filter(Boolean) as string[])),
  ];
  const [sources, lsOrders] = await Promise.all([
    prisma.productSource.findMany({ where: { storeId: 'store1', offerId: { in: offerIds } } }),
    prisma.arbitrageOrder.findMany({ where: { ozonOrderId: { in: targets.map((o) => o.postingNumber) } } }),
  ]);
  const sourceByOffer = new Map(sources.map((s) => [s.offerId, s]));
  const lsByPosting = new Map(lsOrders.map((l) => [l.ozonOrderId, l]));
  const rateMemo = new Map<string, Promise<OrderRates>>();
  const today = todayMsk();
  const midOn = createUsdTryMidLookup();
  const payoutMidFor = (saleAccrualDate: string | null) => midOn(payoutRateDayFor(saleAccrualDate, today));

  let updated = 0;
  for (const order of targets) {
    try {
      const orderDate = order.inProcessAt ?? order.createdAt;
      const buyDate = order.purchaseDate ?? orderDate;
      const [rates, buyRates] = await Promise.all([ratesFor(orderDate, rateMemo), ratesFor(buyDate, rateMemo)]);
      const weight = orderWeight(
        (order.productsJson as OrderProduct[] | null) ?? [],
        sourceByOffer,
        lsByPosting.get(order.postingNumber)
      );
      const { breakdown, source } = await computeProfit(
        order,
        accruals.get(order.postingNumber),
        weight,
        rates,
        buyRates,
        acquiringFor(order),
        payoutMidFor
      );
      await prisma.ozonOrder.update({
        where: { postingNumber: order.postingNumber },
        data: {
          // Muhasebe ₺ alışı buradan okur: yalnız karttan çekilen ₺ yazılır, dövizden çevrilen tutar değil
          buyPriceTry: Number(order.buyPrice) > 0 ? Number(order.buyPrice) : null,
          netProfit: breakdown.netProfitUsd,
          netProfitTry: breakdown.netProfitTry,
          profitSource: source,
          profitJson: breakdown as unknown as Prisma.InputJsonObject,
          ...(checkedAt ? { profitCheckedAt: checkedAt } : {}),
        },
      });
      updated++;
    } catch (err) {
      console.warn(`[Kâr] ${order.postingNumber} hesaplanamadı:`, err instanceof Error ? err.message : err);
    }
  }
  return updated;
}

/**
 * Teslim edilmiş (kârı 'ozon') siparişlerin satış tahakkuk günü. Kâr dökümünde (saleAccrualDate) saklıdır;
 * bu alan eklenmeden önce yazılmış dökümler için Ozon'a bir kez sorulur ve dökümüne yazılır.
 */
export async function saleAccrualDays(
  orders: { postingNumber: string; profitSource: string | null; profitJson: Prisma.JsonValue }[]
): Promise<Map<string, string>> {
  const days = new Map<string, string>();
  const missing: typeof orders = [];
  for (const o of orders) {
    if (o.profitSource !== 'ozon' || !o.profitJson) continue;
    const day = (o.profitJson as Partial<OrderProfitBreakdown>).saleAccrualDate;
    if (day) days.set(o.postingNumber, day);
    else missing.push(o);
  }
  if (!missing.length) return days;

  const accruals = await fetchAccruals(missing.map((o) => o.postingNumber));
  for (const o of missing) {
    const day = accruals.get(o.postingNumber)?.find((a) => a.type_id === ACCRUAL.sale)?.accrual_date;
    if (!day) continue;
    days.set(o.postingNumber, day);
    await prisma.ozonOrder.update({
      where: { postingNumber: o.postingNumber },
      data: { profitJson: { ...(o.profitJson as Prisma.JsonObject), saleAccrualDate: day } },
    });
  }
  return days;
}

/**
 * Dönemdeki kesinleşmemiş kârları tazeler: alışı (₺ ya da €/zł) girilmiş, iptal olmayan ve Ozon'a son
 * 6 saatte sorulmamış siparişler. Geçmiş aylar Ozon'dan bir kez indirildiği için sipariş durumu
 * orada eski kalabilir; tahakkuk durumdan bağımsız sorulur.
 */
export async function refreshPeriodProfits(storeId: string, start: Date, end: Date): Promise<number> {
  const cutoff = new Date(Date.now() - PROFIT_RECHECK_MS);
  const orders = await prisma.ozonOrder.findMany({
    where: {
      storeId,
      status: { not: 'cancelled' },
      AND: [
        { OR: [{ buyPrice: { gt: 0 } }, { sourcePrice: { gt: 0 } }] },
        { OR: [{ inProcessAt: { gte: start, lt: end } }, { inProcessAt: null, createdAt: { gte: start, lt: end } }] },
        { OR: [{ profitSource: null }, { profitSource: 'estimate' }] },
        { OR: [{ profitCheckedAt: null }, { profitCheckedAt: { lt: cutoff } }] },
      ],
    },
  });
  return recalcOrderProfits(orders, { checkOzon: true });
}
