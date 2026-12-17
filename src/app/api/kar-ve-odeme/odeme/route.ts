import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/guard';
import { estimatePayouts } from '@/lib/ozon/pendingPayout';

export const dynamic = 'force-dynamic';

/** GET ?year=2026&month=12 → ayın 15'i ve 25'indeki Ozon ödemesi için biriken tahmini tutar. */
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
    return NextResponse.json({ success: true, ...(await estimatePayouts(year, month)) });
  } catch (error) {
    console.error('API /api/kar-ve-odeme/odeme GET Error:', error);
    const message = error instanceof Error ? error.message : 'Ozon ödemesi hesaplanamadı.';
    return NextResponse.json({ success: false, error_message: message }, { status: 500 });
  }
}
