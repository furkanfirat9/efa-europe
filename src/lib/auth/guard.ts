import { timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { parseRole, type UserRole } from './roles';
import {
  readDeviceToken,
  readSessionToken,
  SESSION_COOKIE,
  type DevicePayload,
  type SessionPayload,
} from './session';

/**
 * Çerezin imzası ve süresi yetmez: kullanıcı silinmiş, rolü değişmiş ya da oturum sürümü
 * artmışsa ("Tüm cihazlardan çık", şifre/rol değişikliği) çerez geçersizdir.
 */

async function currentUserAuth(uid: string) {
  return prisma.panelUser.findUnique({
    where: { id: uid },
    select: { sessionVersion: true, role: true },
  });
}

export async function getValidSession(token?: string | null): Promise<SessionPayload | null> {
  const session = await readSessionToken(token);
  if (!session) return null;
  const user = await currentUserAuth(session.uid);
  if (!user || user.sessionVersion !== session.ver) return null;
  const dbRole = parseRole(user.role);
  if (!dbRole) return null;
  // Rol değişmişse (ör. DB üzerinden doğrudan güncellendiyse) yeniden giriş zorunlu.
  if (session.role !== dbRole) return null;
  return { ...session, role: dbRole };
}

export async function getValidDevice(token?: string | null): Promise<DevicePayload | null> {
  const device = await readDeviceToken(token);
  if (!device) return null;
  const user = await currentUserAuth(device.uid);
  return user && user.sessionVersion === device.ver ? device : null;
}

/**
 * Route-handler seviyesinde savunma (defense-in-depth): proxy.ts dışında her API ucunda
 * oturum ve rol doğrulaması yapar.
 */
export async function requireRole(
  request: NextRequest,
  allowedRoles: readonly UserRole[]
): Promise<{ session: SessionPayload; error?: never } | { session?: never; error: NextResponse }> {
  const session = await getValidSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return {
      error: NextResponse.json(
        { success: false, error_message: 'Oturum gerekli. Lütfen tekrar giriş yapın.' },
        { status: 401 }
      ),
    };
  }
  if (!allowedRoles.includes(session.role)) {
    return {
      error: NextResponse.json(
        { success: false, error_message: 'Bu işlem için yetkiniz yok.' },
        { status: 403 }
      ),
    };
  }
  return { session };
}

export function requireAdmin(request: NextRequest) {
  return requireRole(request, ['admin']);
}

/** Cron uçları için sabit zamanlı Bearer CRON_SECRET doğrulaması. */
export function verifyCronAuth(request: NextRequest): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error('[cron] CRON_SECRET tanımlı değil.');
    return NextResponse.json({ success: false, error: 'Yetkisiz.' }, { status: 401 });
  }
  const expected = Buffer.from(`Bearer ${secret}`, 'utf8');
  const received = Buffer.from(request.headers.get('authorization') || '', 'utf8');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return NextResponse.json({ success: false, error: 'Yetkisiz.' }, { status: 401 });
  }
  return null;
}
