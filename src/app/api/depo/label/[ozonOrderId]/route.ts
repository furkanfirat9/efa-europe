import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/guard';
import { readPrivateBlobBuffer } from '@/lib/blob/blobClient';
import { prisma } from '@/lib/db/prisma';
import { isTestWarehouseOrder, WAREHOUSE_RETENTION_DAYS } from '@/lib/warehouse/parcels';

const SAFE_ORDER_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

/**
 * GET /api/depo/label/[ozonOrderId]
 * Siparişin Ozon kargo etiketini (PDF) private Vercel Blob üzerinden güvenli şekilde sunar.
 * ?download=1 gönderilirse dosya indirilir; aksi halde tarayıcıda yeni sekmede açılır.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ ozonOrderId: string }> }
) {
  try {
    const auth = await requireRole(request, ['admin', 'warehouse']);
    if (auth.error) return auth.error;

    const { ozonOrderId: rawId } = await context.params;
    let ozonOrderId: string;
    try {
      ozonOrderId = decodeURIComponent(rawId || '').trim();
    } catch {
      return NextResponse.json({ success: false, error_message: 'Invalid order id' }, { status: 400 });
    }

    if (!SAFE_ORDER_ID_RE.test(ozonOrderId)) {
      return NextResponse.json({ success: false, error_message: 'Invalid order id' }, { status: 400 });
    }

    const order = await prisma.arbitrageOrder.findUnique({
      where: { ozonOrderId },
      select: { labelPdfUrl: true, productName: true, createdAt: true },
    });

    if (!order?.labelPdfUrl || isTestWarehouseOrder(ozonOrderId, order.productName)) {
      return NextResponse.json({ success: false, error_message: 'Label not found' }, { status: 404 });
    }

    // Depo kullanıcısı yalnızca operasyonel penceredeki (son 30 gün) etiketlere erişebilir.
    if (auth.session.role === 'warehouse') {
      const cutoffMs = Date.now() - WAREHOUSE_RETENTION_DAYS * 86_400_000;
      if (order.createdAt.getTime() < cutoffMs) {
        return NextResponse.json({ success: false, error_message: 'Label not found' }, { status: 404 });
      }
    }

    // Yalnızca güvenilir Vercel Blob host'una BLOB_READ_WRITE_TOKEN gönder.
    let blobUrlValid = false;
    try {
      const parsed = new URL(order.labelPdfUrl);
      blobUrlValid =
        parsed.protocol === 'https:' && parsed.hostname.endsWith('.blob.vercel-storage.com');
    } catch {
      blobUrlValid = false;
    }
    if (!blobUrlValid) {
      return NextResponse.json({ success: false, error_message: 'Label not found' }, { status: 404 });
    }

    const pdfBuffer = await readPrivateBlobBuffer(order.labelPdfUrl);
    const safeName = `ozon_label_${ozonOrderId.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`;
    const download = request.nextUrl.searchParams.get('download') === '1';

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('API /api/depo/label GET Error:', error);
    return NextResponse.json(
      { success: false, error_message: 'Etiket dosyası okunamadı.' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
