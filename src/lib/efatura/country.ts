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

// Lotmi / Ozon adresi bazen Rusça adın Latin yazımıyla geliyor ("Rossiya", 2026-12-07: invoice'ta 4 sipariş durdu).
// Kiril adların Latin karşılıkları otomatik üretilir; elle yazılan Latin varyantlar da eklenir.
const CYR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const transliterate = (s: string) => s.replace(/[а-яё]/g, (ch) => CYR[ch] ?? ch);

const EXTRA_LATIN: Record<string, string> = {
  rossija: 'RU', rossia: 'RU', 'rossijskaja federatsija': 'RU', 'rossiyskaya federatsiya': 'RU',
  kazakhstan: 'KZ', qazaqstan: 'KZ',
  belarus: 'BY', belorussiya: 'BY', 'respublika belarus': 'BY',
  azerbaidzhan: 'AZ', azerbaydzhan: 'AZ', azerbajdzhan: 'AZ',
  armeniya: 'AM', armenija: 'AM', hayastan: 'AM',
  kirgiziya: 'KG', kirgizija: 'KG', kyrgyzstan: 'KG',
  uzbekistan: 'UZ', ozbekiston: 'UZ',
  gruziya: 'GE', gruzija: 'GE', sakartvelo: 'GE',
  mongoliya: 'MN', mongolija: 'MN',
  turkmeniya: 'TM', turkmenija: 'TM',
  turtsiya: 'TR', turcija: 'TR',
};

const normalize = (s: string) => s.trim().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

const INDEX: Record<string, string> = (() => {
  const out: Record<string, string> = { ...EXTRA_LATIN };
  for (const [key, code] of Object.entries(ALIASES)) {
    out[key] = code;
    const latin = transliterate(key);
    if (latin !== key && !out[latin]) out[latin] = code;
  }
  return out;
})();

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
  const lower = cleaned.toLowerCase();
  const lowerTr = cleaned.toLocaleLowerCase('tr-TR');
  const code = INDEX[lower] ?? INDEX[lowerTr] ?? INDEX[transliterate(lower)] ?? null;
  return {
    meta: code ? LOTMI_COUNTRIES[code] : null,
    raw: cleaned,
    fallback: false,
  };
}
