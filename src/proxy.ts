import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getValidSession } from '@/lib/auth/guard';
import { canRoleAccessPath, defaultHomeForRole } from '@/lib/auth/roles';
import { SESSION_COOKIE, sessionCookieOptions, sessionNeedsTouch, touchSessionToken } from '@/lib/auth/session';

/**
 * Panelin giriş kapısı (Next 16'da middleware'in yeni adı: proxy; Node.js üzerinde çalışır).
 *
 * Oturumu olmayan istek hiçbir sayfaya ya da API ucuna ulaşamaz:
 *   - sayfa isteği → /login adresine yönlendirilir (nereye gitmek istediği korunur)
 *   - API isteği   → 401 ve kısa bir JSON hata
 *
 * Oturum çerezinin imzası ve süresi kontrol edilir, ardından veritabanından oturumun
 * iptal edilip edilmediğine bakılır (guard.ts). Panel kullanıldıkça son işlem zamanı
 * birkaç dakikada bir yenilenir; 12 saat işlem olmazsa oturum kapanır.
 */

// /api/cron: Vercel Cron'un çerezi yoktur; bu adresler CRON_SECRET'ı kendileri kontrol eder.
// /api/hava-durumu: giriş sayfasının hava durumu; yalnızca herkese açık veri döner.
const PUBLIC_PATHS = ['/login', '/api/auth/login', '/api/auth/logout', '/api/auth/device', '/api/hava-durumu', '/api/cron'];

const isPublic = (pathname: string) => PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isApiPath = pathname.toLowerCase().startsWith('/api/');

  let session;
  try {
    session = await getValidSession(request.cookies.get(SESSION_COOKIE)?.value);
  } catch (error) {
    console.error('proxy: oturum kontrol edilemedi', error);
    return NextResponse.json(
      { success: false, error_message: 'Oturum kontrol edilemedi. Biraz sonra tekrar deneyin.' },
      { status: 503 }
    );
  }

  if (isPublic(pathname)) {
    // Girişi olan kullanıcı giriş sayfasına gelirse rolünün ana sayfasına alınır.
    if (session && pathname === '/login') {
      return NextResponse.redirect(new URL(defaultHomeForRole(session.role), request.url));
    }
    return NextResponse.next();
  }

  if (session) {
    if (!canRoleAccessPath(session.role, pathname)) {
      if (isApiPath) {
        return NextResponse.json(
          { success: false, error_message: 'Bu işlem için yetkiniz yok.' },
          { status: 403 }
        );
      }
      return NextResponse.redirect(new URL(defaultHomeForRole(session.role), request.url));
    }

    const response = NextResponse.next();
    if (sessionNeedsTouch(session)) {
      response.cookies.set(SESSION_COOKIE, await touchSessionToken(session), sessionCookieOptions(session));
    }
    return response;
  }

  if (isApiPath) {
    return NextResponse.json(
      { success: false, error_message: 'Oturum gerekli. Lütfen tekrar giriş yapın.' },
      { status: 401 }
    );
  }

  const loginUrl = new URL('/login', request.url);
  // Girişten sonra kullanıcının gitmek istediği sayfaya dönebilmek için.
  if (pathname !== '/') loginUrl.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  // Tüm /api/* istekleri (sonu dosya uzantısına benzese bile) her zaman buradan geçer;
  // yalnızca API dışındaki bilinen statik varlık uzantıları hariç tutulur.
  matcher: [
    '/api/:path*',
    '/((?!api/|_next/static|_next/image|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|css|js|mjs|map|txt|xml|woff|woff2|ttf)$).*)',
  ],
};
