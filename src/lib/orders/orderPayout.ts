import { prisma } from '@/lib/db/prisma';
import {
  computeOrderTryBreakdown,
  createUsdTryMidLookup,
  payoutRateDayFor,
  refreshPeriodProfits,
  saleAccrualDays,
  todayMsk,
  type OrderProfitBreakdown,
} from '@/lib/orders/profit';
import { monthRangeMsk } from '@/lib/ozon/postings';

/**
 * Kâr ve Ödeme tablosu: sipariş başına Ozon'un ödeyeceği tutar ve gerçek net kâr (₺ ve $).
 *
 *   ödeme $   = satış − komisyon − platform ve aracılık − lojistik − diğer Ozon kalemleri (ceza vb.) − aracı banka
 *               (kâr dökümünden, src/lib/orders/profit.ts; teslimattan sonra Ozon'un gerçek kesintileri, önce tahmin)
 *   ödeme ₺   = ödeme $ × TCMB döviz alış-satış ortalaması: ödeme günü geçtiyse o günün, gelmediyse bugünün kuru
 *   LS payı ₺ = LS depo ücreti (kabul + sevk + paket, tarifeden) aynı kurla
 *   alış ₺    = karttan çekilen gerçek ₺; henüz girilmediyse €/zł alışın ₺ karşılığı
 *   net kâr ₺ = ödeme ₺ − alış ₺ − LS payı ₺
 *
 * Ödeme günü satışın tahakkuk (teslim) gününden bulunur: 1–15 → ayın 25'i, 16–son → sonraki ayın 15'i.
 * Teslim edilmemiş siparişin ödeme günü belli değildir; bugünün kuruyla çevrilir.
 *
 * Ozon'a her açılışta gidilmez: kesintiler kâr dökümünde saklı ve sipariş başına en fazla 6 saatte bir tazelenir,
 * teslim günü de dökümde saklanır (saleAccrualDate). Kurlar fx modüllerinde önbellekte.
 */

export interface OrderPayoutRow {
  postingNumber: string;
  /** Ödeme günü (YYYY-MM-DD); teslim edilmediyse null */
  payDate: string | null;
  payoutUsd: number;
  payoutTry: number | null;
  buyTry: number | null;
  depotTry: number | null;
  netProfitUsd: number;
  netProfitTry: number | null;
  /** Kesintiler tahmin (Ozon henüz tahakkuk etmedi) */
  estimate: boolean;
}

export async function orderPayouts(year: number, month: number): Promise<OrderPayoutRow[]> {
  const { start, end } = monthRangeMsk(year, month);
  // Kesinleşmemiş kârlar tazelenir (sipariş başına en fazla 6 saatte bir Ozon'a sorulur).
  await refreshPeriodProfits('store1', start, end).catch((err) =>
    console.warn('[Kâr ve Ödeme] Kârlar tazelenemedi:', err instanceof Error ? err.message : err)
  );

  const orders = (
    await prisma.ozonOrder.findMany({
      where: {
        storeId: 'store1',
        status: { not: 'cancelled' },
        OR: [{ inProcessAt: { gte: start, lt: end } }, { inProcessAt: null, createdAt: { gte: start, lt: end } }],
      },
      select: { postingNumber: true, buyPrice: true, profitSource: true, profitJson: true },
    })
  ).filter((o) => o.profitJson !== null);

  const saleDays = await saleAccrualDays(orders);
  const today = todayMsk();
  const midOn = createUsdTryMidLookup();

  return Promise.all(
    orders.map(async (o): Promise<OrderPayoutRow> => {
      const b = o.profitJson as unknown as OrderProfitBreakdown;
      const saleDay = saleDays.get(o.postingNumber) ?? null;
      const fx = await midOn(payoutRateDayFor(saleDay, today));
      const t = computeOrderTryBreakdown(b, {
        cardBuyPrice: o.buyPrice,
        saleAccrualDate: saleDay,
        payoutUsdTry: fx?.rate ?? null,
      });
      return {
        postingNumber: o.postingNumber,
        payDate: t.payDate,
        payoutUsd: t.payoutUsd,
        payoutTry: t.payoutTry,
        buyTry: t.buyTry,
        depotTry: t.depotTry,
        netProfitUsd: b.netProfitUsd,
        netProfitTry: t.netProfitTry,
        estimate: o.profitSource !== 'ozon',
      };
    })
  );
}
