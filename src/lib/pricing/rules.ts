import { calculateFulfillmentCosts, calculateShippingCosts } from '@/lib/calculator/profitCalculator';

/**
 * Otomatik fiyatlandırma kuralları (kullanıcıyla 2026-09-26'da kararlaştırıldı).
 *
 * Satılmamış ürün için ileriye dönük hesap: "bu ürün P $'dan satılırsa ne kalır?"
 *   net kâr = P − P × (komisyon + acquiring + aracılık) − min(P × platform, 200 ₽)
 *             − depoya gelmiş maliyet (banka kur farkıyla) − Ozon kargosu − depo ücreti
 *   marj    = net kâr ÷ depoya gelmiş maliyet   (satıştan değil, bağlanan sermayeden)
 *
 * Fiyat kararı, en ucuz Ozon rakibine göre (kullanıcı, 2026-10-11; bütün ürünler):
 *   rakip − 11 ₽ (tam dolara aşağı) %20 marjı aşıyorsa      → %20 marj fiyatı (rakip çok pahalı diye fiyat şişmez)
 *   %10 marj ile %20 arasındaysa (en az 5 $ kâr)             → rakip − 11 ₽ (rakibi yeneriz)
 *   %10'un altında kalıyorsa (rakibi kârla yenemiyoruz)      → %15 marj fiyatı (fiyat yarışına girilmez)
 *   rakip yoksa                                              → %20 marj fiyatı
 *   rakip Amazon'un KDV hariç fiyatının altındaysa → yok sayılır (kullanıcı: genelde Çinli satıcı, sahte ürün;
 *   orijinali bu fiyatın altına satmak mümkün değil)
 * Eskiden (2026-09-26 – 10-11): rakibe asgari %8 kâra kadar inilir, inilemezse %25, rakipsiz %35; rakip pahalıysa
 * sınırsız yaklaşılırdı (MMB6652B: rakip 674 $, %25 fiyatı 377 $).
 */
export const PRICING = {
  /** 'gross' = Amazon KDV dahil fiyatı; Polonya KDV kaydı bitince 'net' (doğrudan KDV hariç tedarik). */
  vatMode: 'gross' as 'gross' | 'net',
  /** Amazon.de'den depoya kargo, her ürüne sabit. amazon.pl'de sayfada "DARMOWA dostawa" yazıyorsa 0,
   *  yazmıyorsa bu değer (bilinmeyen kargo için temkinli varsayım). */
  amazonShippingEur: 5.99,
  /** amazon.pl yalnız KDV dahil fiyat gösteriyor (hesap orada Business değil); KDV hariç = fiyat ÷ 1,23 */
  plVatRate: 0.23,
  /** Amazon.de'de KDV hariç fiyat okunamazsa sayfadaki KDV dahil fiyatın içindeki oran varsayılır */
  deVatRate: 0.19,
  /** amazon.pl'de ücretsiz kargo sınırı ("powyżej 65zł"); sepeti gizli üründe teslimat yazısı olmadığı için buna bakılır */
  plFreeShippingPln: 65,
  /** Amazon'un en erken teslimi taramadan bu kadar günden uzaksa kanal alınamaz sayılır. Ozon'un son gönderimi siparişten
   *  3-4 gün sonra (2026-11-02, 86 siparişin 79'u; en çok 5). Amazon normalde 3 gün yazıyor, hafta sonu girince 5
   *  (çarşamba → pazartesi); 6 tolerans, sınırda her gün gidip gelmesin. O gün 896 teklif 1-4 gün, 52 teklif 7 gün ve üstü
   *  (X9000/10: 14 gün), arası boştu. */
  maxDeliveryDays: 6,
  /** Kartın TL'den çektiği tutar ECB kurunun bu kadar üstünde; alışın ödendiği para birimine göre ayrı. 2026-11-02 ölçümü,
   *  son 10 gün, aynı günün ECB kuruyla: euro %4,73 (4 sipariş, iki kart da aynı), zloti %3,44 (21 sipariş). Bütün 51
   *  siparişte euro %4,85, zloti %4,37; zlotideki düşüşün nedeni bilinmiyor. Kullanıcı 2026-11-03'te euro %4,75'i onayladı,
   *  zloti 2026-10-10'dan beri %3,5. Alışa ve depoya kargoya eklenir; Ozon kargosu ve depo ücreti kartla ödenmiyor. */
  bankFxPct: { EUR: 0.0475, PLN: 0.035 },
  /** Amazon ağırlığına kutu/dolgu payı. LS'nin ölçtüğü ağırlık ürün ağırlığından çoğunlukla 150–275 g fazla, ürünün
   *  ağırlığıyla oransal büyümüyor (2026-10-10, 9 gönderi); alt sınır bu yüzden 150 g'dan 250 g'a çıktı. */
  packagingPct: 0.1,
  packagingMinG: 250,
  /** Kutulu ağırlığa (Amazon / Icecat) LS'nin dış paketi: JF4031E0 Icecat kutusu 2 280 g, LS 2 540 g ölçtü. */
  boxPadG: 250,
  /** Ozon kartındaki ağırlık kaynaksız tahmindir (yüklemede çoğunlukla ürün + %10). Rakiple aramızda yeterli fark varsa
   *  kutu payı %10 yerine %15 sayılır: maliyet yükselir ama fiyat yine rakibin altında kalır (kullanıcı: 2026-10-24 %30,
   *  2026-10-25 %15 — araştırılmış ağırlık gelince kural yalnız birkaç kaynaksız üründe kaldı). */
  cardWeightPct: 0.1,
  cardWeightSafePct: 0.15,
  /** Gerçek kargo ağırlığı tahminin bu katını aşıyorsa ölçüm hatası sayılır
   *  (HX6064/87: 4 fırça başlığı 1,42 kg ölçüldü, LS'ye soruldu). */
  realWeightMaxRatio: 3,
  /** Amazon ağırlığı bunun altındaysa anlamsız sayılır ("1 g" gibi). */
  minPlausibleWeightG: 50,
  /** Ozon kartının paketli ağırlığı bunun altındaysa ürün gerçekten hafiftir (başlık, bıçak, ampul): 50 g altı ağırlıklar
   *  da kabul edilir (2026-10-11, kullanıcı; 18 ürünün kârı hesaplanamıyordu). */
  smallItemMaxCardG: 250,
  /** Marj üst sınırı: rakip ne kadar pahalı olursa olsun fiyat bu marjı aşmaz; rakipsiz ürün de bu marjla satılır. */
  targetMargin: 0.2,
  noRivalMargin: 0.2,
  /** Rakibi kârla yenemediğimizde (rakip − 11 ₽ asgari kârın altında) kalınan marj. */
  noBeatMargin: 0.15,
  /** Asgari net kâr (rakibi yenerken inilebilecek en alt): maliyetin %10'u, en az 5 $ (30 $'lık üründe %10 kargo ve
   *  kur oynamasında zarara döner). Eskiden %8. */
  minProfitPct: 0.1,
  minProfitUsd: 5,
  undercutRub: 11,
  /** Bizim 1 $'ımızın vitrindeki yeşil (Ozon Bank) ruble karşılığı ÷ Ozon'un rakip fiyatını çevirdiği kur.
   *  2026-10-02 ölçümü, 8 ürün: vitrin 81,90 ₽/$, yeşil indirim %0,95 → 81,12 ₽/$; endeks kuru 83,25 ₽/$.
   *  Bu çarpan olmadan rakibin 11 ₽ değil ~%3 altına düşüyorduk (XP9207/30: 850 ₽). Amaç rakibe olabildiğince
   *  yakın durmak: Ozon fiyatları yakın iki satıcıya da kârlı etiket veriyor, rakibinkini bozmak fiyat savaşı açar.
   *  Bazı ürünlerde Ozon bu farkı uygulamıyor (endeks = bizim $ ÷ rakip $; muhtemelen rakip dolarla satıyor);
   *  0,9744 orada bizi rakibin üstüne çıkardı (2026-10-02, 9 ürün sarıya düştü). Hangisi olduğu ürünün kendi
   *  endeksinden okunur, bkz. storefrontFactorFor. */
  storefrontRateFactor: 0.9744,
  /** Endeksten ölçülen oran bunun üstündeyse Ozon kur farkı uygulamıyor sayılır (iki durumun ortası;
   *  endeks iki haneye yuvarlandığı için ölçüm ±0,005 oynuyor). */
  noFactorThreshold: 0.987,
  oldPriceMultiplier: 1.2,
  /** AB → Rusya ihracatında satış fiyatı bunu geçemez (AGENTS.md §5); kural fiyatı aşarsa sınırın hemen altına çekilir */
  exportLimitEur: 750,
  /** Acquiring ödeme yöntemine göre değişiyor: Ozon Bank %1,90, banka kartı %1,16, СБП %0,49. Ozon'un ürün başına
   *  verdiği oran (~%1) bunu yansıtmıyor; 10 siparişin ortalaması %1,54 → kullanıcı %1,5'i seçti (2026-10-10). */
  acquiringPct: 0.015,
  /**
   * 1 Ocak 2027 Rusya sınır ötesi %22 ithalat KDV'si (363-ФЗ, Lotmi/Ozon resmi duyurusu, 2026-12-16).
   * Pazaryeri her iki tutar grubunda da KDV'yi satıcı ödemesinden keser:
   *  - ≤ 200 €: 22 / 122 ≈ %18,0328 (1 Ocak 2027'den itibaren ödenen siparişlerde; vitrinde 30 Aralık'ta açılır).
   *  - > 200 €: %5 gümrüğü alıcı öder ama KDV matrahına gümrük de dahil edilir → 0,22 × 1,05 / 1,22 ≈ %18,9344.
   *    1 Ocak'tan itibaren gümrüğe giren tüm > 200 € gönderilerde kesildiği için vitrinde 16 Aralık'ta açıldı;
   *    30 Aralık'a kadar paket yoldayken kur oynamasına karşı eşik 190 € güvenlik payıyla uygulanır.
   */
  ruVat: {
    thresholdEur: 200,
    interimThresholdEur: 190,
    underRate: 22 / 122,
    overRate: (0.22 * 1.05) / 1.22,
    overActiveFrom: '2026-12-16T00:00:00+03:00',
    underActiveFrom: '2026-12-30T00:00:00+03:00',
    orderUnderActiveFrom: '2027-01-01T00:00:00+03:00',
  },
} as const;

export interface RuVatSchedule {
  /** Eşik ($); bunun üstünde overRate, altında/eşitse underRate uygulanır */
  thresholdUsd: number;
  /** Eşiğin Euro karşılığı (190 € ara dönem ya da 200 €) */
  thresholdEur: number;
  underRate: number;
  overRate: number;
}

/** Verilen tarihte geçerli Rusya KDV eşiği ve kesinti oranları (`mode: 'order'` sipariş tahakkuk tarihlerini baz alır). */
export function ruVatScheduleFor(
  eurUsd: number,
  asOf: Date = new Date(),
  mode: 'pricing' | 'order' = 'pricing'
): RuVatSchedule {
  const { thresholdEur, interimThresholdEur, underRate, overRate, overActiveFrom, underActiveFrom, orderUnderActiveFrom } =
    PRICING.ruVat;
  const t = asOf.getTime();
  const overOn = t >= Date.parse(overActiveFrom);
  const underOn = t >= Date.parse(mode === 'order' ? orderUnderActiveFrom : underActiveFrom);
  const effEur = mode === 'pricing' && overOn && !underOn ? interimThresholdEur : thresholdEur;
  return {
    thresholdUsd: effEur * eurUsd,
    thresholdEur: effEur,
    underRate: underOn ? underRate : 0,
    overRate: overOn ? overRate : 0,
  };
}

/** Bu satış fiyatında ($) kesilecek Rusya ithalat KDV'si oranı (0, ~0,1803 ya da ~0,1893). */
export function ruVatRateAt(priceUsd: number, vat: RuVatSchedule | null | undefined): number {
  if (!vat || priceUsd <= 0) return 0;
  return priceUsd > vat.thresholdUsd ? vat.overRate : vat.underRate;
}

/** Ozon'un kestiği kargodan çıkan ağırlık bu sınırı aşmıyorsa depo yanlış tartmış sayılır, kendi ağırlığımız kullanılır
 *  (NA555/00: LS 1,12 kg girdi, kutulu ~10 kg; 2026-10-31, kullanıcı). */
export const REAL_WEIGHT_MIN_G: Record<string, number> = { 'NA555/00': 7500 };

/** Ozon'un satış fiyatından kestiği, ürüne göre değişmeyen kalemler (sipariş kârı ve fiyat önerisi ortak kullanır). */
export const OZON_GLOBAL_FEES = {
  /** Ozon komisyonu tahakkuk etmeden finansal veride oran yoksa */
  defaultCommissionPct: 0.05,
  /** "Электронная услуга подключения к логистической Платформе Ozon" (tahakkuk tipi 123), gönderi başına en fazla 200 ₽ */
  platformPct: 0.02,
  platformCapRub: 200,
  /** "Услуги по заключению договора на организацию международной перевозки" (tahakkuk tipi 122);
   *  tek tahakkuktan çıkarıldı: 42703766-0246-1'de 21,82 ₽ = 6.613 ₽ × %0,33 */
  intermediaryPct: 0.0033,
  /** Ozon satıcının dolar fiyatını CBR USD kurunun bu katıyla rubleye çeviriyor (6.613 ₽ ÷ 76 $ = 87,013; CBR 86,5857) */
  saleRateFactor: 1.005,
} as const;

/** Platform hizmetinin 200 ₽ tavanı dolar olarak (Ozon'un satıcı kuru CBR USD × 1,005); kur yoksa null = tavansız */
export const platformCapUsdFor = (cbrUsd: number | null | undefined) =>
  cbrUsd ? OZON_GLOBAL_FEES.platformCapRub / (cbrUsd * OZON_GLOBAL_FEES.saleRateFactor) : null;

export type WeightSource ='ozon-real' | 'researched' | 'amazon-package' | 'icecat-package' | 'amazon-item' | 'ozon-card' | 'small-item' | 'none';

export interface WeightInput {
  amzItemG?: number | null;
  amzPackageG?: number | null;
  /** Araştırılmış kutulu ağırlık (ProductSource.researchedPackageWeightG) */
  researchedPackageG?: number | null;
  /** Icecat kutulu ağırlığı (ProductSource.icecatPackageWeightG) */
  icecatPackageG?: number | null;
  ozonCardG?: number | null;
  /** Ozon'un teslim edilmiş siparişte kestiği kargo kademesinden (kademe × 500 g) */
  realG?: number | null;
}

/**
 * Kargo ağırlığı: ürün daha önce gönderildiyse Ozon'un kestiği kargo kademesinden (`realG`), yoksa tahmin.
 * Tahmin: araştırılmış kutulu ağırlık > Amazon kutulu ağırlığı > Icecat kutulu ağırlığı (+ LS dış paketi) > Amazon ürün
 * ağırlığı + paket payı > Ozon kartı.
 */
export function shippingWeight({ amzItemG = null, amzPackageG = null, researchedPackageG = null, icecatPackageG = null, ozonCardG = null, realG = null }: WeightInput) {
  const est = estimatedWeight(amzItemG, amzPackageG, researchedPackageG, icecatPackageG, ozonCardG);
  if (realG && (!est.grams || realG <= est.grams * PRICING.realWeightMaxRatio)) {
    return { grams: realG, source: 'ozon-real' as WeightSource, check: false };
  }
  return est;
}

function estimatedWeight(
  amzItemG: number | null,
  amzPackageG: number | null,
  researchedPackageG: number | null,
  icecatPackageG: number | null,
  ozonCardG: number | null
) {
  const ok = (g: number | null): g is number => g != null && g >= PRICING.minPlausibleWeightG;
  // Kaynağıyla tek tek kontrol edildi; Amazon'un "ürün ağırlığı" bazen kutudan bile ağır yazılı (BHD341/10: fön 600 g, Amazon 1 090 g)
  if (ok(researchedPackageG)) return { grams: researchedPackageG + PRICING.boxPadG, source: 'researched' as WeightSource, check: false };
  if (ok(amzPackageG)) return { grams: amzPackageG + PRICING.boxPadG, source: 'amazon-package' as WeightSource, check: false };
  // Icecat'te kutunun üründen hafif yazıldığı kayıtlar var (HD2350/80: ürün 2 400 g, kutu 643 g); onlar yok sayılır
  if (ok(icecatPackageG) && !(ok(amzItemG) && icecatPackageG < amzItemG)) {
    return { grams: icecatPackageG + PRICING.boxPadG, source: 'icecat-package' as WeightSource, check: false };
  }
  if (ok(amzItemG)) {
    const pack = Math.max(amzItemG * PRICING.packagingPct, PRICING.packagingMinG);
    return { grams: Math.round(amzItemG + pack), source: 'amazon-item' as WeightSource, check: false };
  }
  if (ok(ozonCardG)) return { grams: ozonCardG, source: 'ozon-card' as WeightSource, check: true };
  // Çok hafif ürün (7–48 g): kart da küçük diyorsa 50 g altı ağırlık gerçektir. Büyük üründe Amazon'un yanlış "1 g"si
  // kart ağır olduğu için buraya gelmez, yukarıda kart ağırlığı kullanılır.
  const small = [amzPackageG, icecatPackageG, amzItemG, ozonCardG].filter((g): g is number => g != null && g > 0);
  if (small.length && ozonCardG != null && ozonCardG > 0 && ozonCardG < PRICING.smallItemMaxCardG) {
    return { grams: Math.max(...small) + PRICING.packagingMinG, source: 'small-item' as WeightSource, check: false };
  }
  return { grams: 0, source: 'none' as WeightSource, check: true };
}

export interface CostInput {
  /** Seçilen kanaldaki alış fiyatı (Amazon.de ya da amazon.pl, €) */
  purchaseEur: number;
  /** O kanaldan depoya kargo (€) */
  shippingEur: number;
  /** Bu alışın banka kur farkı (PRICING.bankFxPct, ödendiği para birimine göre) */
  fxPct: number;
  weightG: number;
  eurUsd: number;
  /** Satıştan tavansız kesilen oranlar toplamı (komisyon + acquiring + aracılık), ör. 0.068 */
  feePct: number;
  /** Platform hizmeti oranı; gönderi başına platformCapUsd ile sınırlı */
  platformPct: number;
  /** Platform hizmetinin tavanı (200 ₽, $); kur bilinmiyorsa null = tavansız */
  platformCapUsd: number | null;
  /** Rusya KDV takvimi için referans zaman (varsayılan: şimdi) ve mod ('order' geçmiş sipariş tahminlerinde) */
  asOf?: Date;
  ruVatMode?: 'pricing' | 'order';
}

export interface CostBase {
  landedUsd: number;
  ozonShippingUsd: number;
  depotUsd: number;
  /** Satıştan bağımsız giderler toplamı */
  fixedUsd: number;
  feePct: number;
  platformPct: number;
  platformCapUsd: number | null;
  ruVat?: RuVatSchedule | null;
}

// Tip denetiminden geçmeyen yerel script'ler fxPct vermez: maliyet NaN çıkmasın diye yüksek oran varsayılır
export function costBase({
  purchaseEur,
  shippingEur,
  fxPct = PRICING.bankFxPct.EUR,
  weightG,
  eurUsd,
  feePct,
  platformPct,
  platformCapUsd,
  asOf,
  ruVatMode = 'pricing',
}: CostInput): CostBase {
  const landedUsd = (purchaseEur + shippingEur) * eurUsd * (1 + fxPct);
  const ozonShippingUsd = calculateShippingCosts(weightG).totalShipping * eurUsd;
  const depotUsd = calculateFulfillmentCosts(weightG).totalFulfillment * eurUsd;
  return {
    landedUsd,
    ozonShippingUsd,
    depotUsd,
    fixedUsd: landedUsd + ozonShippingUsd + depotUsd,
    feePct,
    platformPct,
    platformCapUsd,
    ruVat: ruVatScheduleFor(eurUsd, asOf, ruVatMode),
  };
}

/** Bu fiyattan satışta Ozon'un satış fiyatı üzerinden kestiği toplam (komisyonlar + Rusya ithalat KDV'si) */
function salesFees(price: number, c: CostBase) {
  const platform = price * c.platformPct;
  const vat = price * ruVatRateAt(price, c.ruVat);
  return price * c.feePct + (c.platformCapUsd == null ? platform : Math.min(platform, c.platformCapUsd)) + vat;
}

export function profitAt(price: number, c: CostBase) {
  const profit = price - salesFees(price, c) - c.fixedUsd;
  return { profit, margin: c.landedUsd > 0 ? profit / c.landedUsd : 0 };
}

function solvePriceForVatRate(profitUsd: number, c: CostBase, vatRate: number) {
  const need = c.fixedUsd + profitUsd;
  const effFee = c.feePct + vatRate;
  const uncapped = need / (1 - effFee - c.platformPct);
  const capped = c.platformCapUsd != null && uncapped * c.platformPct > c.platformCapUsd;
  return Math.ceil(capped ? (need + c.platformCapUsd!) / (1 - effFee) : uncapped);
}

/** Bu net kârı bırakan en düşük tam dolar fiyat (200 € altı/üstü Rusya KDV geçişi dahil). */
export function priceForProfit(profitUsd: number, c: CostBase) {
  if (!c.ruVat || (c.ruVat.underRate === 0 && c.ruVat.overRate === 0)) {
    return solvePriceForVatRate(profitUsd, c, 0);
  }
  const pLow = solvePriceForVatRate(profitUsd, c, c.ruVat.underRate);
  if (pLow <= c.ruVat.thresholdUsd) return pLow;
  const pHigh = solvePriceForVatRate(profitUsd, c, c.ruVat.overRate);
  return Math.max(pHigh, Math.floor(c.ruVat.thresholdUsd) + 1);
}

export const minProfitUsd = (landedUsd: number) => Math.max(landedUsd * PRICING.minProfitPct, PRICING.minProfitUsd);

/** Asgari kâr (%10, en az 5 $), rakibi yenemeyince %15, üst sınır %20 ve rakipsiz (%20) fiyatlar; hiçbiri tabanın altına inmez. */
export function marginPrices(c: CostBase) {
  const floorPrice = priceForProfit(minProfitUsd(c.landedUsd), c);
  // Ucuz üründe marj kârı "en az 5 $" tabanının altında kalabiliyor (1871016030: 35 $ < 37 $)
  const targetPrice = Math.max(priceForProfit(c.landedUsd * PRICING.targetMargin, c), floorPrice);
  const noRivalPrice = Math.max(priceForProfit(c.landedUsd * PRICING.noRivalMargin, c), floorPrice);
  const noBeatPrice = Math.max(priceForProfit(c.landedUsd * PRICING.noBeatMargin, c), floorPrice);
  return { floorPrice, targetPrice, noRivalPrice, noBeatPrice };
}

/**
 * Ozon'un bu ürünün endeksinde kullandığı oran: endeks ÷ (bizim fiyat ÷ rakip $).
 * İki durum görülüyor: ~0,974 (rakip rubleyle satıyor, vitrin kuru farkı) ve 1 (fark yok). Endeks yuvarlandığı ve
 * Ozon onu saatler sonra yeniden hesapladığı için ölçüm tam alınmaz, en yakın duruma oturtulur. Endeks yoksa 0,9744.
 */
export function storefrontFactorFor(indexValue: number | null | undefined, customerPrice: number, rivalUsd: number) {
  if (!indexValue || indexValue <= 0 || customerPrice <= 0 || rivalUsd <= 0) return PRICING.storefrontRateFactor;
  const measured = indexValue / (customerPrice / rivalUsd);
  return measured >= PRICING.noFactorThreshold ? 1 : PRICING.storefrontRateFactor;
}

/** rival: rakibin 11 ₽ altı · rival-cap: rakip pahalı, %20'de duruldu · no-beat: rakibi kârla yenemiyoruz, %15 ·
 *  no-rival / fake-rival: %20 · check: eski kural (artık üretilmiyor; kayıtlı eski önerilerde görünebilir) */
export type PriceRule ='rival' | 'rival-cap' | 'no-beat' | 'no-rival' | 'fake-rival' | 'check';

export interface PriceDecision {
  price: number;
  oldPrice: number;
  /** Ozon'un kendi indirimlerinin inemeyeceği alt sınır (asgari kâr fiyatı) */
  minPrice: number;
  rule: PriceRule;
  targetPrice: number;
  floorPrice: number;
  rivalTarget: number | null;
}

/**
 * @param rivalUsd  en ucuz Ozon rakibi, satıcı para biriminde (USD)
 * @param netPurchaseUsd seçilen kanalın KDV hariç fiyatı; rakip bunun altındaysa sahte sayılır
 * @param rubPerUsd rakibin ruble fiyatı ÷ dolar fiyatı (Ozon'un kendi çevrimi)
 * @param storefrontFactor bu ürün için storefrontFactorFor sonucu
 */
export function decidePrice(
  c: CostBase,
  rivalUsd: number | null,
  rubPerUsd: number | null,
  netPurchaseUsd: number,
  storefrontFactor: number = PRICING.storefrontRateFactor
): PriceDecision {
  const { floorPrice, targetPrice, noRivalPrice: noRival, noBeatPrice } = marginPrices(c);
  const withOld = (price: number, rule: PriceRule, rivalTarget: number | null): PriceDecision => ({
    price,
    oldPrice: Math.round(price * PRICING.oldPriceMultiplier),
    minPrice: floorPrice,
    rule,
    targetPrice,
    floorPrice,
    rivalTarget,
  });

  const fakeRival = !!rivalUsd && rivalUsd < netPurchaseUsd;
  if (rivalUsd && rivalUsd > 0 && rubPerUsd && rubPerUsd > 0 && !fakeRival) {
    // Müşterinin gördüğü rublede rakibin 11 ₽ altı: rakip ₽ = rivalUsd × rubPerUsd, bizim 1 $ vitrinde
    // rubPerUsd × storefrontFactor ₽. Ozon yalnız tam sayı USD kabul ediyor: aşağı yuvarlanır,
    // fark 11 ₽ ile ~1 $ (≈80 ₽) arasında kalır.
    const rivalTarget = Math.floor((rivalUsd - PRICING.undercutRub / rubPerUsd) / storefrontFactor);
    // Rakip pahalı: ona yaklaşmak marjı %20'nin üstüne çıkarır → %20'de durulur. Ozon'un saçma rakip verisi de
    // (XV1473/00'da 611.074 $) böylece fiyatı uçuramaz.
    if (rivalTarget > targetPrice) return withOld(targetPrice, 'rival-cap', rivalTarget);
    // Rakibi asgari kârla (%10, en az 5 $) yenebiliyoruz
    if (rivalTarget >= floorPrice) return withOld(rivalTarget, 'rival', rivalTarget);
    // Yenemiyoruz: fiyat yarışına girilmez, %15'te kalınır
    return withOld(noBeatPrice, 'no-beat', rivalTarget);
  }

  return withOld(noRival, fakeRival ? 'fake-rival' : 'no-rival', null);
}
