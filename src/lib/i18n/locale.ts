export const SUPPORTED_LOCALES = ['tr', 'ru', 'pl'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'tr';

export const LOCALE_COOKIE = 'panel_locale';

export const LOCALE_META: Record<Locale, { code: string; label: string; intl: string }> = {
  tr: { code: 'TR', label: 'Türkçe', intl: 'tr-TR' },
  ru: { code: 'RU', label: 'Русский', intl: 'ru-RU' },
  pl: { code: 'PL', label: 'Polski', intl: 'pl-PL' },
};

/** "ru-RU", "pl", "tr-TR" gibi dil etiketlerini desteklenen bir Locale değerine indirger. */
export function normalizeLocale(value: string | null | undefined): Locale | null {
  if (!value) return null;
  const base = value.trim().toLowerCase().split(/[-_]/)[0];
  if (base === 'tr' || base === 'ru' || base === 'pl') return base;
  return null;
}

/**
 * HTTP `Accept-Language` başlığını q ağırlığına göre sıralayıp ilk desteklenen dili döndürür.
 * Örn: "ru-RU,ru;q=0.9,en-US;q=0.8" → "ru", "pl-PL,pl;q=0.9" → "pl".
 */
export function detectLocaleFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;

  const candidates = header
    .split(',')
    .map((part, index) => {
      const [rawTag, ...params] = part.trim().split(';');
      const qParam = params.find((p) => p.trim().toLowerCase().startsWith('q='));
      const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return {
        tag: rawTag?.trim() ?? '',
        q: Number.isFinite(q) ? q : 0,
        index,
      };
    })
    .filter((item) => item.tag && item.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

  for (const item of candidates) {
    const matched = normalizeLocale(item.tag);
    if (matched) return matched;
  }

  return DEFAULT_LOCALE;
}

/** Tarayıcının `navigator.languages` listesinden ilk desteklenen dili döndürür. */
export function detectLocaleFromNavigator(
  languages?: readonly string[],
  fallbackLanguage?: string
): Locale | null {
  const list = languages && languages.length > 0 ? languages : fallbackLanguage ? [fallbackLanguage] : [];
  for (const tag of list) {
    const matched = normalizeLocale(tag);
    if (matched) return matched;
  }
  return null;
}

/** Kullanıcının manuel dil seçimini 1 yıl boyunca çerezde saklar. */
export function persistLocaleCookie(locale: Locale): void {
  if (typeof document === 'undefined') return;
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax${secure}`;
}
