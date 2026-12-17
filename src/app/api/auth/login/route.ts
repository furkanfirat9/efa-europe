import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { getValidDevice } from '@/lib/auth/guard';
import { defaultHomeForRole, parseRole } from '@/lib/auth/roles';
import {
  checkLimit,
  markAttemptSuccess,
  reserveAttempt,
  type LimitKey,
  type LimitState,
} from '@/lib/auth/loginLimit';
import {
  createDeviceToken,
  createSessionToken,
  DEVICE_COOKIE,
  deviceCookieOptions,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/auth/session';

/** POST { username, password } → oturum çerezi + tanıdık tarayıcı çerezi */

const MAX_USERNAME_LEN = 64;
const MAX_PASSWORD_LEN = 256;
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

// Kullanıcı adı yanlış olduğunda da şifre kontrolü kadar zaman harcanır; böylece
// yanıt süresinden kullanıcı adının var olup olmadığı anlaşılamaz.
let decoyHash: Promise<string> | null = null;
const getDecoyHash = () => (decoyHash ??= hashPassword('gecersiz-parola-ornegi'));

function resolveClientIp(request: NextRequest): string {
  // Vercel edge tarafından ezilen başlıkları öncele; aksi halde rightmost güvenilir hop'u kullan.
  const vercelIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp) return vercelIp;
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean);
  if (xff && xff.length > 0) return xff[xff.length - 1];
  return 'local';
}

function lockedResponse(limit: LimitState) {
  const retryAfter = Math.ceil(limit.retryAfterMs / 1000);
  return NextResponse.json(
    {
      success: false,
      error_code: 'RATE_LIMITED',
      error_message: 'Çok fazla hatalı deneme yapıldı.',
      retry_after: retryAfter,
    },
    { status: 429, headers: { 'Retry-After': String(retryAfter), ...NO_STORE_HEADERS } }
  );
}

export async function POST(request: NextRequest) {
  try {
    const ip = resolveClientIp(request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error_code: 'MISSING_CREDENTIALS', error_message: 'Kullanıcı adı ve şifre gerekli.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const rawUsername = (body as Record<string, unknown>)?.username;
    const password = (body as Record<string, unknown>)?.password;
    if (
      typeof rawUsername !== 'string' ||
      typeof password !== 'string' ||
      !rawUsername.trim() ||
      !password ||
      rawUsername.length > MAX_USERNAME_LEN ||
      password.length > MAX_PASSWORD_LEN
    ) {
      return NextResponse.json(
        { success: false, error_code: 'MISSING_CREDENTIALS', error_message: 'Kullanıcı adı ve şifre gerekli.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const username = rawUsername.trim().toLowerCase();

    const user = await prisma.panelUser.findUnique({ where: { username } });

    // Bu hesaba daha önce giriş yapmış tarayıcı yalnızca kendi sayacına bakar.
    const device = await getValidDevice(request.cookies.get(DEVICE_COOKIE)?.value);
    const knownDevice = device && user && device.uid === user.id ? device : null;
    const keys: LimitKey[] = knownDevice ? [{ deviceId: knownDevice.did }] : [{ ip }, { username }];

    const before = await checkLimit(keys);
    if (before.retryAfterMs > 0) return lockedResponse(before);

    // Paralel brute-force yarışını kapatmak için scrypt öncesi denemeyi kaydet.
    const attemptId = await reserveAttempt({ ip, username, deviceId: knownDevice?.did ?? null });

    const valid = user
      ? await verifyPassword(password, user.passwordHash)
      : (await verifyPassword(password, await getDecoyHash()), false);

    const role = user ? parseRole(user.role) : null;
    if (!user || !valid || !role) {
      const after = await checkLimit(keys);
      if (after.retryAfterMs > 0) return lockedResponse(after);
      return NextResponse.json(
        {
          success: false,
          error_code: 'INVALID_CREDENTIALS',
          error_message: 'Kullanıcı adı ya da şifre hatalı.',
          remaining: after.remaining,
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    await markAttemptSuccess(attemptId);
    await prisma.panelUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

    const response = NextResponse.json(
      {
        success: true,
        username: user.username,
        role,
        redirectTo: defaultHomeForRole(role),
      },
      { headers: NO_STORE_HEADERS }
    );
    response.cookies.set(SESSION_COOKIE, await createSessionToken({ ...user, role }), sessionCookieOptions());
    // Tarayıcı aynı kimliği korur; süresi her girişte 90 gün uzar.
    response.cookies.set(
      DEVICE_COOKIE,
      await createDeviceToken(user, knownDevice?.did ?? randomUUID()),
      deviceCookieOptions
    );
    return response;
  } catch (error) {
    console.error('API /api/auth/login Error:', error);
    return NextResponse.json(
      {
        success: false,
        error_code: 'SERVER_ERROR',
        error_message: 'Giriş yapılamadı.',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
