import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { parseTrNumber } from '@/lib/format';
import { recalcOrderProfits } from '@/lib/orders/profit';
import { extractProductMeta } from '@/lib/orders/productMeta';
import { monthRangeMsk, postingQuantity, postingTotalPrice } from '@/lib/ozon/postings';
import { ordersWithoutTaskWhere } from '@/lib/fulfillment/missing';

export const dynamic = 'force-dynamic';

/** Sevkiyat görevi açılmamış açık siparişlerin gönderi numaraları ("Fulfillment'a eklenmeyenler" filtresi). */
async function findOrdersWithoutTask(): Promise<Set<string>> {
  const orders = await prisma.ozonOrder.findMany({
    where: await ordersWithoutTaskWhere(),
    select: { postingNumber: true },
  });
  return new Set(orders.map((o) => o.postingNumber));
}

function parsePriceFromRaw(p: any): number {
  if (!p) return 0;
  if (p.products && Array.isArray(p.products)) return postingTotalPrice(p);
  return Number(p.totalPrice || 0);
}

async function computeStoreStats(storeId = 'store1', startDate?: Date, endDate?: Date) {
  const where: any = { storeId };

  if (startDate && endDate) {
    where.AND = [
      {
        OR: [
          { inProcessAt: { gte: startDate, lt: endDate } },
          { inProcessAt: null, createdAt: { gte: startDate, lt: endDate } },
        ],
      },
    ];
  }

  const allOrders = await prisma.ozonOrder.findMany({
    where,
    select: {
      totalPrice: true,
      currency: true,
      status: true,
      buyPrice: true,
      buyCurrency: true,
      buyPriceTry: true,
      sourcePrice: true,
      netProfitTry: true,
    },
  });

  const totalOrders = allOrders.length;
  const awaitingOrders = allOrders.filter((o) =>
    ['awaiting_deliver', 'awaiting_packaging', 'awaiting_registration'].includes(o.status)
  ).length;
  const cancelledOrders = allOrders.filter((o) => o.status === 'cancelled').length;

  let totalRevenueUsd = 0;
  let totalBuyCostTry = 0;
  let totalNetProfitTry = 0;
  let recordedBuyCount = 0;

  for (const o of allOrders) {
    if (o.status === 'cancelled') continue;

    const salePrice = Number(o.totalPrice) || 0;
    const currency = o.currency || 'USD';
    if (currency === 'USD') {
      totalRevenueUsd += salePrice;
    } else if (currency === 'RUB') {
      totalRevenueUsd += salePrice / 86.5;
    }

    // Kullanıcı ne yazdıysa kur çevirme olmadan doğrudan toplanır
    if (o.buyPrice !== null && o.buyPrice !== undefined && Number(o.buyPrice) > 0) {
      totalBuyCostTry += Number(o.buyPrice);
      recordedBuyCount++;
    }

    if (o.netProfitTry) {
      totalNetProfitTry += Number(o.netProfitTry);
    }
  }

  // Alış ₺ ya da döviz (€/zł) olarak girildiyse kâr hesaplanır
  const uncalculatedOrders = allOrders.filter(
    (o) => o.status !== 'cancelled' && !(Number(o.buyPrice) > 0) && !(Number(o.sourcePrice) > 0)
  ).length;

  return {
    totalOrders,
    awaitingOrders,
    cancelledOrders,
    uncalculatedOrders,
    totalRevenueUsd,
    totalBuyCostTry,
    totalNetProfitTry,
    recordedBuyCount,
  };
}

/**
 * GET /api/siparisler
 * Sipariş listesini ve KPI kart verilerini döner.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const status = searchParams.get('status') || 'all';
    const limit = Math.min(Number(searchParams.get('limit')) || 500, 1000);
    const yearParam = searchParams.get('year');
    const monthParam = searchParams.get('month');

    let startDate: Date | undefined = undefined;
    let endDate: Date | undefined = undefined;

    if (yearParam && monthParam) {
      const y = parseInt(yearParam, 10);
      const m = parseInt(monthParam, 10); // 1-indexed: 1 = Ocak, 9 = Eylül
      if (!isNaN(y) && !isNaN(m) && m >= 1 && m <= 12) {
        // Ozon çekimiyle aynı sınır: ay UTC+3'e göre başlar ve biter.
        ({ start: startDate, end: endDate } = monthRangeMsk(y, m));
      }
    }

    // Sadece Avrupa (Polonya) Mağazası (store1) listelenecek
    const where: any = { storeId: 'store1' };
    const andConditions: any[] = [];

    if (startDate && endDate) {
      andConditions.push({
        OR: [
          { inProcessAt: { gte: startDate, lt: endDate } },
          { inProcessAt: null, createdAt: { gte: startDate, lt: endDate } },
        ],
      });
    }

    if (status !== 'all') {
      if (status === 'awaiting') {
        andConditions.push({
          status: { in: ['awaiting_deliver', 'awaiting_packaging', 'awaiting_registration'] },
        });
      } else if (status === 'uncalculated') {
        andConditions.push({
          status: { not: 'cancelled' },
          AND: [
            { OR: [{ buyPrice: null }, { buyPrice: { lte: 0 } }] },
            { OR: [{ sourcePrice: null }, { sourcePrice: { lte: 0 } }] },
          ],
        });
      } else if (status === 'unfulfilled') {
        andConditions.push(await ordersWithoutTaskWhere({ withBuyPrice: true }));
      } else {
        andConditions.push({ status });
      }
    }

    if (search) {
      andConditions.push({
        OR: [
          { postingNumber: { contains: search, mode: 'insensitive' } },
          { productOfferId: { contains: search, mode: 'insensitive' } },
          { productTitle: { contains: search, mode: 'insensitive' } },
          { supplier: { contains: search, mode: 'insensitive' } },
          { supplierOrderId: { contains: search, mode: 'insensitive' } },
          { customerCity: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    const [orders, stats, withoutTask] = await Promise.all([
      prisma.ozonOrder.findMany({
        where,
        orderBy: { inProcessAt: 'asc' },
        take: limit,
      }),
      computeStoreStats('store1', startDate, endDate),
      findOrdersWithoutTask(),
    ]);

    // Tüm siparişler arasında varsa mevcut ürün görsellerini offerId ile eşle
    const imageByOfferId = new Map<string, string>();
    for (const o of orders) {
      const meta = extractProductMeta(o);
      const img = o.productImage || meta.image;
      const off = (meta.offerId || o.productOfferId || '').trim();
      if (off && img) {
        imageByOfferId.set(off, img);
      }
    }

    const enrichedOrders = orders.map((o) => {
      const meta = extractProductMeta(o);
      const salePrice = Number(o.totalPrice) || parsePriceFromRaw(o);
      const currency = o.currency || 'USD';
      const offerId = meta.offerId || o.productOfferId || '-';
      const title = meta.title || o.productTitle || '-';
      let image = o.productImage || meta.image || null;

      // Eğer bu siparişte görsel eksikse, aynı offerId'ye sahip diğer siparişin görselini kullan
      if (!image && offerId !== '-' && imageByOfferId.has(offerId)) {
        image = imageByOfferId.get(offerId) || null;
      }

      // Belgenin private blob adresi istemciye gönderilmez (bkz. /api/siparisler/document).
      const { documentUrl: _documentUrl, ...rest } = o;
      return {
        ...rest,
        salePrice,
        currency,
        productOfferId: offerId,
        productTitle: title,
        productImage: image,
        quantity: postingQuantity(o.productsJson),
        missingFulfillment: withoutTask.has(o.postingNumber),
      };
    });

    return NextResponse.json({
      success: true,
      items: enrichedOrders,
      total: stats.totalOrders,
      stats,
    });
  } catch (error: any) {
    console.error('API /api/siparisler GET Error:', error);
    return NextResponse.json(
      { success: false, error_message: error.message || 'Siparişler yüklenemedi.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/siparisler
 * Belirli bir siparişin alış, kart, tedarik ve sipariş no bilgilerini günceller.
 */
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      postingNumber,
      buyPrice,
      buyCurrency,
      sourcePrice,
      sourceCurrency,
      paymentCard,
      supplier,
      supplierOrderId,
      supplierTracking,
      purchaseDate,
      status,
      notes,
      year,
      month,
    } = body;

    if (!postingNumber) {
      return NextResponse.json(
        { success: false, error_message: 'postingNumber zorunludur.' },
        { status: 400 }
      );
    }

    // Mevcut siparişi bul
    const existing = await prisma.ozonOrder.findUnique({
      where: { postingNumber: String(postingNumber).trim() },
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error_message: 'Sipariş bulunamadı.' },
        { status: 404 }
      );
    }

    // Alış fiyatı TL'dir, tabloya ne yazıldıysa odur. Kâr kayıttan sonra recalcOrderProfits ile hesaplanır.
    const parsedBuyPrice =
      buyPrice !== undefined && buyPrice !== null && buyPrice !== '' ? parseTrNumber(buyPrice) : null;
    const numBuyPrice = parsedBuyPrice !== null && !isNaN(parsedBuyPrice) ? parsedBuyPrice : null;

    // Sitedeki orijinal tutar (€ / zł). Yalnızca bilgi amaçlıdır; kâr hesabı TL alışla yapılır.
    const parsedSourcePrice =
      sourcePrice !== undefined && sourcePrice !== null && sourcePrice !== '' ? parseTrNumber(sourcePrice) : null;
    const numSourcePrice = parsedSourcePrice !== null && parsedSourcePrice > 0 ? parsedSourcePrice : null;
    if (numSourcePrice !== null && !['EUR', 'PLN'].includes(sourceCurrency)) {
      return NextResponse.json(
        { success: false, error_message: 'Para birimi EUR ya da PLN olmalıdır.' },
        { status: 400 }
      );
    }

    // Satın alma / Karttan çekim tarihi (purchaseDate) belirleme
    let resolvedPurchaseDate: Date | null | undefined = undefined;
    if (purchaseDate !== undefined) {
      resolvedPurchaseDate = purchaseDate ? new Date(purchaseDate) : null;
    } else if (buyPrice !== undefined) {
      if (numBuyPrice !== null && !isNaN(numBuyPrice)) {
        // Alış fiyatı ilk kez girildiğinde veya varsa mevcut tarihi koruyarak bugün olarak mühürle
        resolvedPurchaseDate = existing.purchaseDate || new Date();
      } else {
        // Alış fiyatı tamamen silindiyse tarihi de sıfırla
        resolvedPurchaseDate = null;
      }
    }

    const updateData: any = {
      ...(buyPrice !== undefined ? { buyPrice: numBuyPrice, buyPriceTry: numBuyPrice } : {}),
      ...(resolvedPurchaseDate !== undefined ? { purchaseDate: resolvedPurchaseDate } : {}),
      ...(sourcePrice !== undefined
        ? { sourcePrice: numSourcePrice, sourceCurrency: numSourcePrice !== null ? sourceCurrency : null }
        : {}),
      buyCurrency: 'TRY',
      ...(paymentCard !== undefined ? { paymentCard: paymentCard || null } : {}),
      ...(supplier !== undefined ? { supplier: supplier || null } : {}),
      ...(supplierOrderId !== undefined ? { supplierOrderId: supplierOrderId || null } : {}),
      ...(supplierTracking !== undefined ? { supplierTracking: supplierTracking || null } : {}),
      ...(status ? { status } : {}),
      ...(notes !== undefined ? { notes: notes || null } : {}),
    };

    let patchStartDate: Date | undefined = undefined;
    let patchEndDate: Date | undefined = undefined;
    if (year && month) {
      ({ start: patchStartDate, end: patchEndDate } = monthRangeMsk(Number(year), Number(month)));
    } else {
      // Dönem gelmediyse siparişin kendi tarihinin ayı kullanılır.
      const refDate = existing.inProcessAt || existing.createdAt || new Date();
      const local = new Date(refDate.getTime() + 3 * 3600 * 1000);
      ({ start: patchStartDate, end: patchEndDate } = monthRangeMsk(
        local.getUTCFullYear(),
        local.getUTCMonth() + 1
      ));
    }

    const where = { postingNumber: String(postingNumber).trim() };
    let updated = await prisma.ozonOrder.update({ where, data: updateData });

    // Alış (₺, €/zł veya alış tarihi) değiştiyse kâr yeniden hesaplanır; alış tutarları boşaldıysa kâr silinir.
    const costChanged =
      (buyPrice !== undefined && numBuyPrice !== existing.buyPrice) ||
      (sourcePrice !== undefined &&
        (updated.sourcePrice !== existing.sourcePrice || updated.sourceCurrency !== existing.sourceCurrency)) ||
      (resolvedPurchaseDate !== undefined &&
        (updated.purchaseDate?.getTime() ?? null) !== (existing.purchaseDate?.getTime() ?? null));
    if (costChanged) {
      if (Number(updated.buyPrice) > 0 || Number(updated.sourcePrice) > 0) {
        // Ozon kesintisi tahakkuk ettiyse gerçek tutarlar, etmediyse tarife tahmini yazılır.
        await recalcOrderProfits([updated], { checkOzon: true });
        updated = await prisma.ozonOrder.findUniqueOrThrow({ where });
      } else {
        updated = await prisma.ozonOrder.update({
          where,
          data: {
            netProfit: null,
            netProfitTry: null,
            profitSource: null,
            profitJson: Prisma.DbNull,
            profitCheckedAt: null,
          },
        });
      }
    }

    const stats = await computeStoreStats('store1', patchStartDate, patchEndDate);

    // Ürün başlığı ve offer_id'nin kaybolmaması için metadata zenginleştirmesi
    const meta = extractProductMeta(updated);
    const { documentUrl: _documentUrl, ...updatedRest } = updated;
    const enrichedUpdated = {
      ...updatedRest,
      salePrice: Number(updated.totalPrice) || parsePriceFromRaw(updated),
      productOfferId: meta.offerId || updated.productOfferId || '-',
      productTitle: meta.title || updated.productTitle || '-',
      productImage: updated.productImage || meta.image || null,
    };

    return NextResponse.json({
      success: true,
      item: enrichedUpdated,
      stats,
    });
  } catch (error: any) {
    console.error('API /api/siparisler PATCH Error:', error);
    return NextResponse.json(
      { success: false, error_message: error.message || 'Güncelleme başarısız oldu.' },
      { status: 500 }
    );
  }
}
