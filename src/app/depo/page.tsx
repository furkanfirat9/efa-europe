import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getValidSession } from '@/lib/auth/guard';
import { canRoleAccessPath, defaultHomeForRole } from '@/lib/auth/roles';
import { SESSION_COOKIE } from '@/lib/auth/session';
import { detectLocaleFromAcceptLanguage, LOCALE_COOKIE, normalizeLocale } from '@/lib/i18n/locale';
import { loadWarehouseParcels } from '@/lib/warehouse/parcels';
import { WarehouseTracker } from './_components/WarehouseTracker';

export const metadata: Metadata = {
  title: 'EFA Europe — Depo',
  description: 'Kargo takip',
};

export default async function WarehousePage() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const session = await getValidSession(cookieStore.get(SESSION_COOKIE)?.value);
  if (!session) redirect('/login?next=/depo');
  if (!canRoleAccessPath(session.role, '/depo')) {
    redirect(defaultHomeForRole(session.role));
  }

  const savedLocale = normalizeLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const initialLocale = savedLocale ?? detectLocaleFromAcceptLanguage(headerStore.get('accept-language'));
  const initialData = await loadWarehouseParcels({ scope: 'active', role: session.role });

  return (
    <WarehouseTracker
      initialLocale={initialLocale}
      hasSavedLocale={Boolean(savedLocale)}
      username={session.name}
      isAdmin={session.role === 'admin'}
      initialData={initialData}
    />
  );
}
