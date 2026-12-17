import type { UserRole } from '@/lib/auth/roles';
import { prisma } from '@/lib/db/prisma';
import { extractProductMeta } from '@/lib/orders/productMeta';

function isEstimatedParcel(p: {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  weightGr: number;
  parcelEstimated?: boolean;
}): boolean {
  return (
    Boolean(p.parcelEstimated) ||
    (p.lengthMm === 300 && p.widthMm === 200 && p.heightMm === 150 && p.weightGr === 1200)
  );
}

export type WarehouseOzonStatus =
  | 'awaiting_packaging'
  | 'awaiting_deliver'
  | 'delivering'
  | 'delivered'
  | 'cancelled'
  | 'other';

export interface WarehouseProductItem {
  name: string;
  offerId: string | null;
  brand: string | null;
  partNumber: string | null;
  quantity: number;
  image: string | null;
}

export interface WarehouseOrderEntry {
  ozonOrderId: string;
  /** LS sistemine iletilmiş barkod (birleşik kolide "...-1", "...-2" olabilir). */
  lsBarcode: string;
  splitIndex: number | null;
  /** Bu Ozon siparişi birden fazla tedarik kolisinde geliyorsa toplam koli sayısı. */
  totalParcelsForOrder: number;
  /** Parçalı kolide bu siparişe ait diğer ham takip numaraları. */
  otherTrackings: string[];
  items: WarehouseProductItem[];
  totalQuantity: number;
  weightGr: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  parcelEstimated: boolean;
  hasLabel: boolean;
  warehouseNote: string | null;
  ozonStatus: WarehouseOzonStatus;
  createdAt: string;
}

export interface WarehouseParcelGroup {
  /** Fiziksel kargo kolisinin üzerindeki ham takip numarası (-1/-2 eksiz). */
  tracking: string;
  /** Kolide birden fazla Ozon siparişi var mı? */
  isMultiOrder: boolean;
  orderCount: number;
  totalItems: number;
  hasCancelled: boolean;
  hasNote: boolean;
  isActive: boolean;
  latestCreatedAt: string;
  orders: WarehouseOrderEntry[];
}

export type WarehouseScope = 'active' | 'multi' | 'all';

export interface WarehouseParcelsResponse {
  groups: WarehouseParcelGroup[];
  counts: {
    active: number;
    multi: number;
    all: number;
  };
}

const ACTIVE_WINDOW_DAYS = 14;
const MAX_OPEN_WINDOW_DAYS = 45;
/** Depo rolünün erişebileceği operasyonel geriye dönük pencere (gün). */
export const WAREHOUSE_RETENTION_DAYS = 30;
const MAX_QUERY_LEN = 120;
const WAREHOUSE_MIN_QUERY_LEN = 3;
const WAREHOUSE_MAX_SEARCH_RESULTS = 25;

/**
 * Birleşik kolilerde LS API için eklenen "-1", "-2", ... "-20" son ekini ayıklar.
 * Yalnızca en az 6 karakterlik bir kök kodu takip eden küçük sayısal ekleri ayırır.
 */
export function stripSplitSuffix(rawBarcode: string): {
  raw: string;
  base: string;
  splitIndex: number | null;
} {
  const clean = rawBarcode.trim();
  const match = clean.match(/^([A-Za-z0-9._/]{6,})-([1-9]\d?)$/);
  if (match) {
    const idx = Number(match[2]);
    if (idx >= 1 && idx <= 20) {
      return { raw: clean, base: match[1], splitIndex: idx };
    }
  }
  return { raw: clean, base: clean, splitIndex: null };
}

export function isTestWarehouseOrder(orderId?: string | null, productName?: string | null): boolean {
  const id = (orderId || '').toLowerCase().trim();
  const name = (productName || '').toLowerCase().trim();
  return (
    id.includes('test') ||
    id.startsWith('test') ||
    id === '213123123123123' ||
    name === 'test'
  );
}

function normalizeOzonStatus(status?: string | null): WarehouseOzonStatus {
  const s = (status || '').toLowerCase().trim();
  if (s === 'awaiting_packaging') return 'awaiting_packaging';
  if (s === 'awaiting_deliver') return 'awaiting_deliver';
  if (s === 'delivering') return 'delivering';
  if (s === 'delivered') return 'delivered';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  return 'other';
}

function normalizeBarcodes(ord: {
  trackingBarcodes?: string[] | null;
  amazonTrackingBarcode?: string | null;
}): string[] {
  const source =
    Array.isArray(ord.trackingBarcodes) && ord.trackingBarcodes.length > 0
      ? ord.trackingBarcodes
      : ord.amazonTrackingBarcode
        ? [ord.amazonTrackingBarcode]
        : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of source) {
    const clean = String(item ?? '').trim();
    if (!clean || clean === '-' || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function normalizeSearchToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '');
}

function safeHttpsImage(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  return trimmed.startsWith('https://') ? trimmed : null;
}

/**
 * Polonya deposu (/depo) için yalnızca depoya gerekli alanları (sıfır fiyat/kâr/tedarikçi/müşteri verisi)
 * okuyup fiziksel takip numarasına göre gruplar.
 * `warehouse` rolünde yalnızca son 30 günlük operasyonel pencereye erişim verilir.
 */
export async function loadWarehouseParcels(params: {
  query?: string;
  scope?: WarehouseScope;
  role?: UserRole;
}): Promise<WarehouseParcelsResponse> {
  const role: UserRole = params.role === 'admin' ? 'admin' : 'warehouse';
  const rawQuery = (params.query || '').trim().slice(0, MAX_QUERY_LEN);
  const scope: WarehouseScope = params.scope || 'active';

  const nowMs = Date.now();
  const retentionCutoff = new Date(nowMs - WAREHOUSE_RETENTION_DAYS * 86_400_000);

  const dbOrders = await prisma.arbitrageOrder.findMany({
    where: role === 'warehouse' ? { createdAt: { gte: retentionCutoff } } : undefined,
    orderBy: { createdAt: 'desc' },
    take: role === 'warehouse' ? 400 : 1000,
    select: {
      ozonOrderId: true,
      amazonTrackingBarcode: true,
      trackingBarcodes: true,
      productName: true,
      quantity: true,
      lengthMm: true,
      widthMm: true,
      heightMm: true,
      weightGr: true,
      parcelEstimated: true,
      labelPdfUrl: true,
      warehouseNote: true,
      createdAt: true,
    },
  });

  const validOrders = dbOrders.filter((o) => !isTestWarehouseOrder(o.ozonOrderId, o.productName));
  const postingIds = validOrders.map((o) => o.ozonOrderId);

  // Yalnızca güvenli ürün/durum alanları çekilir — müşteri, fiyat, tedarikçi ve rawDataJson asla çekilmez.
  const ozonRows =
    postingIds.length > 0
      ? await prisma.ozonOrder.findMany({
          where: { postingNumber: { in: postingIds } },
          select: {
            postingNumber: true,
            status: true,
            productImage: true,
            productOfferId: true,
            productTitle: true,
            productsJson: true,
          },
        })
      : [];

  const ozonByPosting = new Map(ozonRows.map((r) => [r.postingNumber, r]));

  // Ürün görseli, marka ve parça/model kodu için ProductSource eşleşmelerini tek toplu sorguda çek.
  const offerIdSet = new Set<string>();
  for (const row of ozonRows) {
    const meta = extractProductMeta(row);
    if (meta.offerId) offerIdSet.add(meta.offerId.trim());
    if (row.productOfferId) offerIdSet.add(row.productOfferId.trim());
    if (Array.isArray(row.productsJson)) {
      for (const p of row.productsJson as Array<Record<string, unknown>>) {
        if (typeof p?.offer_id === 'string' && p.offer_id.trim()) {
          offerIdSet.add(p.offer_id.trim());
        }
      }
    }
  }

  const sources =
    offerIdSet.size > 0
      ? await prisma.productSource.findMany({
          where: { storeId: 'store1', offerId: { in: Array.from(offerIdSet) } },
          select: {
            offerId: true,
            ozonName: true,
            ozonBrand: true,
            ozonPartNumber: true,
            ozonImage: true,
            amzImage: true,
            amzModel: true,
          },
        })
      : [];

  const sourceByOffer = new Map(sources.map((s) => [s.offerId, s]));

  const groupMap = new Map<
    string,
    {
      tracking: string;
      orders: WarehouseOrderEntry[];
      latestCreatedAtMs: number;
    }
  >();

  const activeCutoffMs = nowMs - ACTIVE_WINDOW_DAYS * 86_400_000;
  const maxOpenCutoffMs = nowMs - MAX_OPEN_WINDOW_DAYS * 86_400_000;

  for (const ord of validOrders) {
    const rawBarcodes = normalizeBarcodes(ord);
    if (rawBarcodes.length === 0) continue;

    const ozon = ozonByPosting.get(ord.ozonOrderId);
    const ozonStatus = normalizeOzonStatus(ozon?.status);
    const meta = ozon ? extractProductMeta(ozon) : { offerId: '', title: '', image: '', sku: '' };

    const items: WarehouseProductItem[] = [];
    const rawProducts = Array.isArray(ozon?.productsJson)
      ? (ozon!.productsJson as Array<Record<string, unknown>>)
      : [];

    if (rawProducts.length > 0) {
      for (let i = 0; i < rawProducts.length; i++) {
        const p = rawProducts[i];
        const offerId =
          (typeof p?.offer_id === 'string' && p.offer_id.trim()) ||
          (i === 0 ? (meta.offerId || ozon?.productOfferId || '').trim() : '') ||
          null;
        const src = offerId ? sourceByOffer.get(offerId) : undefined;
        const image = safeHttpsImage(
          src?.ozonImage ||
            (i === 0 ? ozon?.productImage || meta.image || null : null) ||
            src?.amzImage
        );
        const name =
          (typeof p?.name === 'string' && p.name.trim()) ||
          src?.ozonName ||
          (i === 0 ? meta.title || ord.productName || '' : '') ||
          offerId ||
          ord.ozonOrderId;
        const qty = Math.max(1, Math.round(Number(p?.quantity) || (i === 0 ? ord.quantity : 1)));

        items.push({
          name,
          offerId,
          brand: src?.ozonBrand || null,
          partNumber: src?.ozonPartNumber || src?.amzModel || null,
          quantity: qty,
          image,
        });
      }
    } else {
      const offerId = (meta.offerId || ozon?.productOfferId || '').trim() || null;
      const src = offerId ? sourceByOffer.get(offerId) : undefined;
      items.push({
        name: src?.ozonName || meta.title || ord.productName || offerId || ord.ozonOrderId,
        offerId,
        brand: src?.ozonBrand || null,
        partNumber: src?.ozonPartNumber || src?.amzModel || null,
        quantity: Math.max(1, ord.quantity || 1),
        image: safeHttpsImage(src?.ozonImage || ozon?.productImage || meta.image || src?.amzImage),
      });
    }

    const totalQuantity = items.reduce((sum, it) => sum + it.quantity, 0);
    const parsedBarcodes = rawBarcodes.map(stripSplitSuffix);
    const uniqueBaseTrackings = Array.from(new Set(parsedBarcodes.map((b) => b.base)));
    const createdAtIso = ord.createdAt.toISOString();
    const createdAtMs = ord.createdAt.getTime();
    const estimated = isEstimatedParcel(ord);

    for (const parsed of parsedBarcodes) {
      const otherTrackings = uniqueBaseTrackings.filter((t) => t !== parsed.base);
      const entry: WarehouseOrderEntry = {
        ozonOrderId: ord.ozonOrderId,
        lsBarcode: parsed.raw,
        splitIndex: parsed.splitIndex,
        totalParcelsForOrder: uniqueBaseTrackings.length,
        otherTrackings,
        items,
        totalQuantity,
        weightGr: ord.weightGr,
        lengthMm: ord.lengthMm,
        widthMm: ord.widthMm,
        heightMm: ord.heightMm,
        parcelEstimated: estimated,
        hasLabel: Boolean(ord.labelPdfUrl),
        warehouseNote: ord.warehouseNote || null,
        ozonStatus,
        createdAt: createdAtIso,
      };

      const existingGroup = groupMap.get(parsed.base);
      if (existingGroup) {
        if (!existingGroup.orders.some((e) => e.ozonOrderId === entry.ozonOrderId && e.lsBarcode === entry.lsBarcode)) {
          existingGroup.orders.push(entry);
        }
        if (createdAtMs > existingGroup.latestCreatedAtMs) {
          existingGroup.latestCreatedAtMs = createdAtMs;
        }
      } else {
        groupMap.set(parsed.base, {
          tracking: parsed.base,
          orders: [entry],
          latestCreatedAtMs: createdAtMs,
        });
      }
    }
  }

  const allGroups: WarehouseParcelGroup[] = Array.from(groupMap.values()).map((g) => {
    g.orders.sort((a, b) => {
      if (a.splitIndex !== null && b.splitIndex !== null && a.splitIndex !== b.splitIndex) {
        return a.splitIndex - b.splitIndex;
      }
      return a.ozonOrderId.localeCompare(b.ozonOrderId);
    });

    const isRecent = g.latestCreatedAtMs >= activeCutoffMs;
    const hasOpenOrder =
      g.latestCreatedAtMs >= maxOpenCutoffMs &&
      g.orders.some((o) => o.ozonStatus === 'awaiting_packaging' || o.ozonStatus === 'awaiting_deliver');

    return {
      tracking: g.tracking,
      isMultiOrder: g.orders.length > 1,
      orderCount: g.orders.length,
      totalItems: g.orders.reduce((sum, o) => sum + o.totalQuantity, 0),
      hasCancelled: g.orders.some((o) => o.ozonStatus === 'cancelled'),
      hasNote: g.orders.some((o) => Boolean(o.warehouseNote)),
      isActive: isRecent || hasOpenOrder,
      latestCreatedAt: new Date(g.latestCreatedAtMs).toISOString(),
      orders: g.orders,
    };
  });

  allGroups.sort(
    (a, b) => new Date(b.latestCreatedAt).getTime() - new Date(a.latestCreatedAt).getTime()
  );

  const counts = {
    active: allGroups.filter((g) => g.isActive).length,
    multi: allGroups.filter((g) => g.isMultiOrder).length,
    all: allGroups.length,
  };

  if (rawQuery) {
    const qLower = rawQuery.toLowerCase();
    const qCompact = normalizeSearchToken(rawQuery);
    const qBase = normalizeSearchToken(stripSplitSuffix(rawQuery).base);

    // Depo rolünde tek/iki karakterlik genel katalog dökümünü engelle.
    if (role === 'warehouse' && qCompact.length < WAREHOUSE_MIN_QUERY_LEN) {
      return { groups: [], counts };
    }

    const scored = allGroups
      .map((group) => {
        const trackingCompact = normalizeSearchToken(group.tracking);
        let score = 0;

        if (trackingCompact === qCompact || trackingCompact === qBase) {
          score = 100;
        } else if (group.orders.some((o) => normalizeSearchToken(o.lsBarcode) === qCompact)) {
          score = 95;
        } else if (group.orders.some((o) => normalizeSearchToken(o.ozonOrderId) === qCompact)) {
          score = 90;
        } else if (trackingCompact.includes(qCompact) || (qBase.length >= 6 && trackingCompact.includes(qBase))) {
          score = 70;
        } else {
          const matchesOrder = group.orders.some((o) => {
            if (normalizeSearchToken(o.lsBarcode).includes(qCompact)) return true;
            if (normalizeSearchToken(o.ozonOrderId).includes(qCompact)) return true;
            if (o.warehouseNote && o.warehouseNote.toLowerCase().includes(qLower)) return true;
            return o.items.some((it) => {
              if (it.offerId && it.offerId.toLowerCase().includes(qLower)) return true;
              if (it.partNumber && it.partNumber.toLowerCase().includes(qLower)) return true;
              if (it.brand && it.brand.toLowerCase().includes(qLower)) return true;
              if (it.name && it.name.toLowerCase().includes(qLower)) return true;
              return false;
            });
          });
          if (matchesOrder) score = 50;
        }

        return { group, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return new Date(b.group.latestCreatedAt).getTime() - new Date(a.group.latestCreatedAt).getTime();
      })
      .map((item) => item.group);

    return {
      groups: role === 'warehouse' ? scored.slice(0, WAREHOUSE_MAX_SEARCH_RESULTS) : scored,
      counts,
    };
  }

  const filtered =
    scope === 'multi'
      ? allGroups.filter((g) => g.isMultiOrder)
      : scope === 'active'
        ? allGroups.filter((g) => g.isActive)
        : allGroups;

  return { groups: filtered, counts };
}
