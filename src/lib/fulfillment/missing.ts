import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';

/** Depoya henüz gönderilmemiş, kargolanmayı bekleyen siparişler. İptal ve teslim edilenler sayılmaz. */
export const OPEN_ORDER_STATUSES = ['awaiting_registration', 'awaiting_packaging', 'awaiting_deliver'];

/**
 * Avrupa mağazasının (store1) sevkiyat görevi (ArbitrageOrder) açılmamış açık siparişleri.
 *
 * - Varsayılan (`withBuyPrice: false`): Fulfillment'taki sipariş seçici ve satır aksiyonu için tüm açık siparişler.
 * - `withBuyPrice: true`: Siparişler sayfasındaki "Fulfillment'a eklenmeyenler" filtresi ve aynı filtreye giden
 *   Dashboard yapılacaklar sayacı için yalnızca alış fiyatı (₺ ya da €/zł) girilmiş olanlar.
 */
export async function ordersWithoutTaskWhere(opts?: {
  withBuyPrice?: boolean;
}): Promise<Prisma.OzonOrderWhereInput> {
  const records = await prisma.arbitrageOrder.findMany({ select: { ozonOrderId: true } });
  return {
    storeId: 'store1',
    status: { in: OPEN_ORDER_STATUSES },
    postingNumber: { notIn: records.map((r) => r.ozonOrderId) },
    ...(opts?.withBuyPrice ? { OR: [{ buyPrice: { gt: 0 } }, { sourcePrice: { gt: 0 } }] } : {}),
  };
}
