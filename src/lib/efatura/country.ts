/**
 * Lotmi / Ozon teslimat ülkesini Trendyol E-Faturam ISO 3166-1 alpha-2 ülke koduna çevirir.
 *
 * Lotmi'nin 10 Avrasya pazarı (RU, KZ, BY, AZ, AM, KG, UZ, GE, MN, TM) + TR desteklenir.
 * Tanınmayan bir ülke gelirse sessizce 'RU' döndürülmez; null döner ve fatura kesimi durdurulur.
 */

export interface CountryMeta {
  code: string;
  nameTr: string;
  defaultCity: string;
}

export const LOTMI_COUNTRIES: Record<string, CountryMeta> = {
  RU: { code: 'RU', nameTr: 'Rusya Federasyonu', defaultCity: 'Москва' },
  KZ: { code: 'KZ', nameTr: 'Kazakistan', defaultCity: 'Astana' },
  BY: { code: 'BY', nameTr: 'Belarus', defaultCity: 'Minsk' },
  AZ: { code: 'AZ', nameTr: 'Azerbaycan', defaultCity: 'Bakü' },
  AM: { code: 'AM', nameTr: 'Ermenistan', defaultCity: 'Erivan' },
  KG: { code: 'KG', nameTr: 'Kırgızistan', defaultCity: 'Bişkek' },
  UZ: { code: 'UZ', nameTr: 'Özbekistan', defaultCity: 'Taşkent' },
  GE: { code: 'GE', nameTr: 'Gürcistan', defaultCity: 'Tiflis' },
  MN: { code: 'MN', nameTr: 'Moğolistan', defaultCity: 'Ulan Batur' },
  TM: { code: 'TM', nameTr: 'Türkmenistan', defaultCity: 'Aşkabat' },
  TR: { code: 'TR', nameTr: 'Türkiye', defaultCity: 'İstanbul' },
};

const ALIASES: Record<string, string> = {
  // Rusya
  ru: 'RU',
  rus: 'RU',
  'россия': 'RU',
  'российская федерация': 'RU',
  russia: 'RU',
  'russian federation': 'RU',
  rusya: 'RU',
  'rusya federasyonu': 'RU',
  // Kazakistan
  kz: 'KZ',
  kaz: 'KZ',
  'казахстан': 'KZ',
  'республика казахстан': 'KZ',
  kazakhstan: 'KZ',
  'republic of kazakhstan': 'KZ',
  kazakistan: 'KZ',
  // Belarus
  by: 'BY',
  blr: 'BY',
  'беларусь': 'BY',
  'белоруссия': 'BY',
  'республика беларусь': 'BY',
  belarus: 'BY',
  'republic of belarus': 'BY',
  'beyaz rusya': 'BY',
  // Azerbaycan
  az: 'AZ',
  aze: 'AZ',
  'азербайджан': 'AZ',
  'азербайджанская республика': 'AZ',
  azerbaijan: 'AZ',
  'republic of azerbaijan': 'AZ',
  azerbaycan: 'AZ',
  // Ermenistan
  am: 'AM',
  arm: 'AM',
  'армения': 'AM',
  'республика армения': 'AM',
  armenia: 'AM',
  'republic of armenia': 'AM',
  ermenistan: 'AM',
  // Kırgızistan
  kg: 'KG',
  kgz: 'KG',
  'кыргызстан': 'KG',
  'киргизия': 'KG',
  'киргизская республика': 'KG',
  'кыргызская республика': 'KG',
  kyrgyzstan: 'KG',
  'kyrgyz republic': 'KG',
  'kırgızistan': 'KG',
  kirgizistan: 'KG',
  // Özbekistan
  uz: 'UZ',
  uzb: 'UZ',
  'узбекистан': 'UZ',
  'республика узбекистан': 'UZ',
  uzbekistan: 'UZ',
  'republic of uzbekistan': 'UZ',
  'özbekistan': 'UZ',
  ozbekistan: 'UZ',
  // Gürcistan
  ge: 'GE',
  geo: 'GE',
  'грузия': 'GE',
  georgia: 'GE',
  'gürcistan': 'GE',
  gurcistan: 'GE',
  // Moğolistan
  mn: 'MN',
  mng: 'MN',
  'монголия': 'MN',
  mongolia: 'MN',
  'moğolistan': 'MN',
  mogolistan: 'MN',
  // Türkmenistan
  tm: 'TM',
  tkm: 'TM',
  'туркменистан': 'TM',
  'туркмения': 'TM',
  turkmenistan: 'TM',
  'türkmenistan': 'TM',
  // Türkiye
  tr: 'TR',
  tur: 'TR',
  'турция': 'TR',
  'турецкая республика': 'TR',
  turkey: 'TR',
  'türkiye': 'TR',
  turkiye: 'TR',
  'republic of turkey': 'TR',
};

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');

export interface ResolvedCountry {
  meta: CountryMeta | null;
  raw: string | null;
  fallback: boolean;
}

/**
 * Ham ülke metnini ISO-2 bilgisine çevirir.
 * - Boş/null ise geriye dönük uyum için RU (fallback: true) döner.
 * - Dolu ama listede yoksa meta: null döner (sessizce RU'ya düşmez).
 */
export function resolveCountry(raw?: string | null): ResolvedCountry {
  const cleaned = raw ? normalize(raw) : '';
  if (!cleaned) {
    return { meta: LOTMI_COUNTRIES.RU, raw: null, fallback: true };
  }
  const code =
    ALIASES[cleaned.toLowerCase()] ??
    ALIASES[cleaned.toLocaleLowerCase('tr-TR')] ??
    null;
  return {
    meta: code ? LOTMI_COUNTRIES[code] : null,
    raw: cleaned,
    fallback: false,
  };
}
