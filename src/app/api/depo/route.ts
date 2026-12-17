import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/guard';
import { loadWarehouseParcels, type WarehouseScope } from '@/lib/warehouse/parcels';

const VALID_SCOPES = new Set<WarehouseScope>(['active', 'multi', 'all']);

/**
 * GET /api/depo?q=...&scope=active|multi|all
 * Polonya deposu için salt-okunur koli ve Ozon sipariş eşleştirme ucu.
 * Hem "warehouse" hem "admin" rolleri erişebilir; hassas finansal/müşteri verisi içermez.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireRole(request, ['admin', 'warehouse']);
    if (auth.error) return auth.error;

    const q = (request.nextUrl.searchParams.get('q') || '').slice(0, 120);
    const rawScope = request.nextUrl.searchParams.get('scope') || 'active';
    const scope: WarehouseScope = VALID_SCOPES.has(rawScope as WarehouseScope)
      ? (rawScope as WarehouseScope)
      : 'active';

    const result = await loadWarehouseParcels({ query: q, scope, role: auth.session.role });
    return NextResponse.json(
      { success: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('API /api/depo GET Error:', error);
    return NextResponse.json(
      { success: false, error_message: 'Kargolar yüklenemedi.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
