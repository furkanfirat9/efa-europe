import { prisma } from '@/lib/db/prisma';
import { getCbrRates } from '@/lib/fx/cbr';
import { getUsdTryMid } from '@/lib/fx/evds';
import { payDateOf, saleAccrualDays, todayMsk, type OrderProfitBreakdown } from '@/lib/orders/profit';

export { payDateOf, todayMsk };
import { getOzonHeaders, ozonFetch } from '@/lib/ozon/gate';
import { PAYOUT_STORE, PAYOUT_THRESHOLD_USD } from '@/lib/ozon/payouts';

/**
 * Ozon'da biriken ödemenin tahmini (Kâr ve Ödeme sayfası, sağ üst).
 *
 * Ozon ayın 1–15'inde teslim edilenleri o ayın 25'inde, 16–sonunda teslim edilenleri sonraki ayın 15'inde,
 * dolar olarak öder; bakiye PAYOUT_THRESHOLD_USD'ye ulaşmadan ödemez. Biriken tutar yarım aylık finans
 * raporundan (`/v1/finance/cash-flow-statement/list`, ruble) hesaplanır:
 *
 *   satış (delivery.amount + return.amount) ÷ dönemde satışı tahakkuk eden siparişlerin ağırlıklı kuru
 *   (satıcı fiyatı ₽ ÷ satıcı fiyatı $, sipariş günü CBR + %0,5) + kalan kesintiler ÷ dönem sonu CBR kuru
 *
 * Ozon her belgeyi kendi gününün kuruyla çevirdiği için bu bir yaklaşıktır: 1 Eylül–15 Kasım için 2 775,83 $
 * çıktı, ödenen 2 753,72 $ (+%0,8); 15.12.2026 için 1 578,62 $, portal 1 568,71 $ (+%0,6).
 * Dolar, bugün geçerli TCMB alış-satış ortalamasıyla TL'ye çevrilir (aracı kurum bu kuru kullanıyor).
 *
 * Ödeme raporda `OperationCorrectionSeller` olarak görünür ve kendinden önceki bütün bakiyeyi kapatır.
 */

const FIRST_MONTH = { year: 2026, month: 9 };
const CACHE_MS = 10 * 60 * 1000;
/** Bir siparişin satışı, sipariş gününden en geç bu kadar gün sonra tahakkuk eder. */
const ORDER_LOOKBACK_DAYS = 120;

export type PayoutLineStatus = 'paid' | 'pending' | 'open' | 'future' | 'none';

export interface PayoutLine {
  /** Ödeme günü, YYYY-MM-DD */
  payDate: string;
  /** Kapsadığı teslim dönemi, YYYY-MM-DD */
  periodFrom: string;
  periodTo: string;
  /**
   * paid: ödendi · pending: dönem kapandı, ödeme bekleniyor · open: dönem sürüyor, tutar artıyor
   * future: dönem başlamadı · none: o tarihte hesap hareketi yok
   */
  status: PayoutLineStatus;
  /** Bu ödemede gelmesi beklenen tutar; önceki eşik altı dönemlerden devreden dahil */
  usd: number | null;
  tryAmount: number | null;
  /** Tutar 1 000 $'ın altında: bu tarihte ödenmez, sonraki ödemeye kalır */
  belowThreshold: boolean;
}

export interface PayoutEstimate {
  lines: PayoutLine[];
  /** Genel toplam: Ozon'da biriken + yoldaki siparişlerin beklenen ödemesi (seçilen aydan bağımsız) */
  total: {
    usd: number;
    tryAmount: number | null;
    accumulatedUsd: number;
    inTransitUsd: number;
    inTransitCount: number;
  };
  usdTry: number | null;
  usdTryDate: string | null;
}

interface CashFlowPeriod {
  period: { begin: string; end: string };
  begin_balance_amount: number;
  end_balance_amount: number;
  delivery?: { amount?: number };
  return?: { amount?: number };
  others?: { items?: { name: string; price: number }[] };
}

interface Period {
  from: string;
  to: string;
  /** Ödeme düzeltmesi hariç dönem hareketi (₽) */
  netRub: number;
  revenueRub: number;
  /** Bu dönemde ödeme yapıldı (düzeltme satırı var): kendinden önceki dönemler kapandı */
  hasPayout: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Ödeme günü → teslim dönemi. */
function periodOf(payDate: string): { from: string; to: string } {
  const [y, m, d] = payDate.split('-').map(Number);
  if (d === 25) return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-15` };
  const from = new Date(Date.UTC(y, m - 2, 16));
  const to = new Date(Date.UTC(y, m - 1, 0));
  return { from: isoDay(from), to: isoDay(to) };
}

async function fetchPeriods(): Promise<Period[]> {
  const headers = getOzonHeaders(PAYOUT_STORE);
  const today = todayMsk();
  const raw: CashFlowPeriod[] = [];
  let { year: y, month: m } = FIRST_MONTH;
  while (`${y}-${pad(m)}-01` <= today) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const res = await ozonFetch<{ result?: { details?: CashFlowPeriod | CashFlowPeriod[] } }>(
      '/v1/finance/cash-flow-statement/list',
      {
        date: { from: `${y}-${pad(m)}-01T00:00:00Z`, to: `${y}-${pad(m)}-${pad(last)}T23:59:59Z` },
        with_details: true,
        page: 1,
        page_size: 10,
      },
      headers
    );
    raw.push(...([] as CashFlowPeriod[]).concat(res.result?.details ?? []));
    if (m === 12) {
      y++;
      m = 1;
    } else {
      m++;
    }
  }

  return raw
    .map((p) => {
      const corrections = (p.others?.items ?? [])
        .filter((i) => i.name === 'OperationCorrectionSeller')
        .reduce((s, i) => s + Number(i.price), 0);
      return {
        from: p.period.begin.slice(0, 10),
        to: p.period.end.slice(0, 10),
        netRub: Number(p.end_balance_amount) - Number(p.begin_balance_amount) - corrections,
        revenueRub: Number(p.delivery?.amount ?? 0) + Number(p.return?.amount ?? 0),
        hasPayout: corrections !== 0,
      };
    })
    .sort((a, b) => a.from.localeCompare(b.from));
}

/**
 * Dönem → satışı o dönemde tahakkuk eden siparişlerin satıcı fiyatı toplamı (₽ ve $). Kâr dökümünden okunur
 * (satış $ × Ozon'un sipariş kuru, teslim günü); Ozon'a yalnız teslim günü henüz saklanmamış sipariş için gidilir.
 */
async function saleTotalsByPeriod(periods: Period[]): Promise<Map<string, { rub: number; usd: number }>> {
  const out = new Map<string, { rub: number; usd: number }>();
  if (!periods.length) return out;
  const since = new Date(new Date(`${periods[0].from}T00:00:00Z`).getTime() - ORDER_LOOKBACK_DAYS * 86_400_000);
  const orders = await prisma.ozonOrder.findMany({
    where: { storeId: PAYOUT_STORE, currency: 'USD', profitSource: 'ozon', inProcessAt: { gte: since } },
    select: { postingNumber: true, profitSource: true, profitJson: true },
  });
  const days = await saleAccrualDays(orders);
  for (const o of orders) {
    const b = o.profitJson as unknown as OrderProfitBreakdown;
    const day = days.get(o.postingNumber);
    if (!day || !(b.saleUsd > 0) || !b.ozonRubPerUsd) continue;
    const period = periods.find((x) => x.from <= day && day <= x.to);
    if (!period) continue;
    const t = out.get(period.from) ?? { rub: 0, usd: 0 };
    t.rub += b.saleUsd * b.ozonRubPerUsd;
    t.usd += b.saleUsd;
    out.set(period.from, t);
  }
  return out;
}

interface Computed {
  /** İlk ödenmemiş dönemin başı; öncesi ödendi */
  unpaidFrom: string | null;
  firstFrom: string | null;
  /** Ödeme günü → beklenen tutar ($) */
  dueUsd: Map<string, { usd: number; belowThreshold: boolean }>;
  usdTry: number | null;
  usdTryDate: string | null;
  /** Ozon'da biriken, ödenmemiş toplam ($) */
  accumulatedUsd: number;
  /** Henüz teslim edilmemiş siparişlerin beklenen ödemesi ($) */
  inTransitUsd: number;
  inTransitCount: number;
}

/**
 * Yoldaki (teslim edilmemiş, iptal olmayan) siparişlerin beklenen ödemesi: kâr dökümündeki tahmini satış eksi
 * Ozon kesintileri. Ozon bazen lojistiği teslimattan önce bakiyeden düşüyor; o kısım iki kez düşülmüş olur.
 * Kâr dökümü olmayan (alışı girilmemiş) sipariş sayılmaz.
 */
async function inTransitPayout(): Promise<{ usd: number; count: number }> {
  const since = new Date(Date.now() - ORDER_LOOKBACK_DAYS * 86_400_000);
  const orders = await prisma.ozonOrder.findMany({
    where: {
      storeId: PAYOUT_STORE,
      status: { notIn: ['delivered', 'cancelled'] },
      NOT: { profitSource: 'ozon' },
      inProcessAt: { gte: since },
    },
    select: { profitJson: true },
  });
  let usd = 0;
  let count = 0;
  for (const o of orders) {
    const b = o.profitJson as unknown as OrderProfitBreakdown | null;
    if (!b) continue;
    usd += b.saleUsd - b.commissionUsd - b.ozonServicesUsd - b.shippingUsd - b.otherOzonUsd - b.acquiringUsd;
    count++;
  }
  return { usd, count };
}

let cache: { at: number; data: Computed } | null = null;

async function compute(): Promise<Computed> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;

  const periods = await fetchPeriods();
  const lastPayout = periods.map((p) => p.hasPayout).lastIndexOf(true);
  const unpaid = periods.slice(Math.max(lastPayout, 0));
  const sales = await saleTotalsByPeriod(unpaid);
  const today = todayMsk();

  const dueUsd = new Map<string, { usd: number; belowThreshold: boolean }>();
  let carried = 0;
  let accumulatedUsd = 0;
  for (const p of unpaid) {
    const end = p.to < today ? p.to : today;
    const cbr = (await getCbrRates(new Date(`${end}T12:00:00Z`)))?.USD;
    if (!cbr) throw new Error(`${end} için CBR kuru alınamadı.`);
    const s = sales.get(p.from);
    const orderRate = s && s.usd > 0 ? s.rub / s.usd : cbr;
    const usd = p.revenueRub / orderRate + (p.netRub - p.revenueRub) / cbr;
    carried += usd;
    accumulatedUsd += usd;
    const belowThreshold = carried < PAYOUT_THRESHOLD_USD;
    dueUsd.set(payDateOf(p.from), { usd: round2(carried), belowThreshold });
    if (!belowThreshold) carried = 0;
  }

  const inTransit = await inTransitPayout();
  const fx = await getUsdTryMid(new Date(`${today}T12:00:00Z`)).catch(() => null);
  const data: Computed = {
    unpaidFrom: unpaid[0]?.from ?? null,
    firstFrom: periods[0]?.from ?? null,
    dueUsd,
    accumulatedUsd: round2(accumulatedUsd),
    inTransitUsd: round2(inTransit.usd),
    inTransitCount: inTransit.count,
    usdTry: fx ? fx.rate : null,
    usdTryDate: fx ? isoDay(fx.rateDate) : null,
  };
  cache = { at: Date.now(), data };
  return data;
}

/** Seçilen ayın iki ödeme günü (15'i ve 25'i) için biriken ya da beklenen tutar. */
export async function estimatePayouts(year: number, month: number): Promise<PayoutEstimate> {
  const data = await compute();
  const today = todayMsk();

  const lines = [15, 25].map((day): PayoutLine => {
    const payDate = `${year}-${pad(month)}-${pad(day)}`;
    const { from, to } = periodOf(payDate);
    const base = { payDate, periodFrom: from, periodTo: to, usd: null, tryAmount: null, belowThreshold: false };

    if (from > today) return { ...base, status: 'future' };
    if (!data.firstFrom || to < data.firstFrom) return { ...base, status: 'none' };
    if (data.unpaidFrom && from < data.unpaidFrom) return { ...base, status: 'paid' };

    const due = data.dueUsd.get(payDate);
    if (!due) return { ...base, status: 'none' };
    return {
      ...base,
      status: to < today ? 'pending' : 'open',
      usd: due.usd,
      tryAmount: data.usdTry ? round2(due.usd * data.usdTry) : null,
      belowThreshold: due.belowThreshold,
    };
  });

  const totalUsd = round2(data.accumulatedUsd + data.inTransitUsd);
  return {
    lines,
    total: {
      usd: totalUsd,
      tryAmount: data.usdTry ? round2(totalUsd * data.usdTry) : null,
      accumulatedUsd: data.accumulatedUsd,
      inTransitUsd: data.inTransitUsd,
      inTransitCount: data.inTransitCount,
    },
    usdTry: data.usdTry,
    usdTryDate: data.usdTryDate,
  };
}
