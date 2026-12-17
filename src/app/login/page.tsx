import { cookies, headers } from 'next/headers';
import { detectLocaleFromAcceptLanguage, LOCALE_COOKIE, normalizeLocale } from '@/lib/i18n/locale';
import { LoginClient } from './_components/LoginClient';

export default async function LoginPage() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const savedLocale = normalizeLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const initialLocale = savedLocale ?? detectLocaleFromAcceptLanguage(headerStore.get('accept-language'));

  return <LoginClient initialLocale={initialLocale} hasSavedLocale={Boolean(savedLocale)} />;
}
