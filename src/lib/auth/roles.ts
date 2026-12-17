/**
 * Panel kullanıcı rolleri ve erişim sınırları.
 *
 *   - "admin":     tam panel erişimi (tüm sayfalar ve API'ler, /depo dahil)
 *   - "warehouse": Polonya deposu (LS) takip kullanıcısı — yalnızca /depo sayfası,
 *                  /api/depo/* uçları ve /api/auth/{me,logout} erişebilir.
 */
export const USER_ROLES = ['admin', 'warehouse'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const WAREHOUSE_HOME = '/depo';
export const ADMIN_HOME = '/dashboard';

const WAREHOUSE_ALLOWED_PAGES = [WAREHOUSE_HOME];
const WAREHOUSE_ALLOWED_APIS = ['/api/depo', '/api/auth/me', '/api/auth/logout'];

const matchesPrefix = (pathname: string, prefixes: string[]) =>
  prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Yalnızca açıkça tanınan roller döner; bilinmeyen/bozuk değer null olur (fail-closed). */
export function parseRole(value: string | null | undefined): UserRole | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  if (clean === 'admin' || clean === 'warehouse') return clean;
  return null;
}

/** Fail-closed rol normalizasyonu: bilinmeyen/boş değer en düşük yetkiye ('warehouse') düşer. */
export function normalizeRole(value: string | null | undefined): UserRole {
  return parseRole(value) ?? 'warehouse';
}

export function defaultHomeForRole(role: UserRole): string {
  return role === 'admin' ? ADMIN_HOME : WAREHOUSE_HOME;
}

/** Path'i normalize edip (dot-segment ve query ayrıştırarak) rol erişimini kontrol eder. */
export function canRoleAccessPath(role: UserRole, rawPath: string): boolean {
  if (role === 'admin') return true;
  if (!rawPath || !rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('\\')) {
    return false;
  }

  let pathname: string;
  try {
    const parsed = new URL(rawPath, 'https://local.invalid');
    if (parsed.origin !== 'https://local.invalid') return false;
    pathname = parsed.pathname;
  } catch {
    return false;
  }

  if (pathname.toLowerCase().startsWith('/api/')) {
    return matchesPrefix(pathname, WAREHOUSE_ALLOWED_APIS);
  }
  return matchesPrefix(pathname, WAREHOUSE_ALLOWED_PAGES);
}
