import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/guard';
import { orderPayouts } from '@/lib/orders/orderPayout';

export const dynamic = 'force-dynamic';

/** GET ?year=2026&month=12 → ayın siparişleri için Ozon ödemesi ve net kâr (₺). */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.error) return auth.error;
  const { searchParams } = new URL(request.url);
  const year = Number(searchParams.get('year'));
  const month = Number(searchParams.get('month'));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return NextResponse.json({ success: false, error_message: 'Geçersiz dönem.' }, { status: 400 });
  }
  try {
    return NextResponse.json({ success: true, items: await orderPayouts(year, month) });
  } catch (error) {
    console.error('API /api/kar-ve-odeme/siparisler GET Error:', error);
    const message = error instanceof Error ? error.message : 'Sipariş ödemeleri hesaplanamadı.';
    return NextResponse.json({ success: false, error_message: message }, { status: 500 });
  }
}
