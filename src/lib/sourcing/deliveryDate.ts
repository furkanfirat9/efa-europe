/**
 * Amazon sayfasındaki teslimat yazısından en erken teslim tarihi. Yazı olduğu gibi saklanır (ProductSource.deliveryText,
 * plDeliveryText); sayfa dili hesaba göre Türkçe, Almanca ya da Lehçe gelir:
 *   "5,99€ teslimat 16 - 30 Kasım" · "5,99€ teslimat 30 Aralık, 2026 - 13 Mayıs, 2027" · "Lieferung Samstag, 17. Oktober"
 *   "DARMOWA dostawa środa, 12 maja, 2027" · "DARMOWA dostawa 7 stycznia - 12 maja, 2027"
 *
 * Bağımlılığı yok: hem uygulama hem tarama script'leri (Node tip ayıklama ile) içe aktarabilir.
 */

const MONTHS: Record<string, number> = {
  ocak: 0, şubat: 1, mart: 2, nisan: 3, mayıs: 4, haziran: 5, temmuz: 6, ağustos: 7, eylül: 8, ekim: 9, kasım: 10, aralık: 11,
  januar: 0, februar: 1, märz: 2, april: 3, mai: 4, juni: 5, juli: 6, august: 7, september: 8, oktober: 9, november: 10, dezember: 11,
  stycznia: 0, lutego: 1, marca: 2, kwietnia: 3, maja: 4, czerwca: 5, lipca: 6, sierpnia: 7, września: 8, października: 9, listopada: 10, grudnia: 11,
};

/** İlk tarih en erkenidir: "16 - 30 Kasım" → 16 Kasım; yıl yazılıysa hemen ayın arkasındadır */
const FIRST_DATE = new RegExp(
  String.raw`(\d{1,2})\.?\s*(?:[-–]\s*\d{1,2}\.?\s*)?(${Object.keys(MONTHS).join('|')})(?!\p{L})(?:,?\s*(\d{4}))?`,
  'iu'
);

const DAY_MS = 864e5;
/** Yazıda yıl yoksa: taramadan bu kadar gün eski görünen tarih gelecek yıldır ("4 Ocak", Kasım'da okundu) */
const PAST_TOLERANCE_DAYS = 30;

/** Taramadan en erken teslime kaç takvim günü var; tarih okunamazsa null */
export function deliveryDays(text: string | null | undefined, scannedAt: Date | null | undefined) {
  if (!text || !scannedAt) return null;
  const m = text.toLowerCase().match(FIRST_DATE);
  if (!m) return null;
  const scanDay = Date.UTC(scannedAt.getUTCFullYear(), scannedAt.getUTCMonth(), scannedAt.getUTCDate());
  const year = m[3] ? Number(m[3]) : scannedAt.getUTCFullYear();
  let date = Date.UTC(year, MONTHS[m[2]], Number(m[1]));
  if (!m[3] && date < scanDay - PAST_TOLERANCE_DAYS * DAY_MS) date = Date.UTC(year + 1, MONTHS[m[2]], Number(m[1]));
  return Math.round((date - scanDay) / DAY_MS);
}

/**
 * Stok yazısındaki kargo hazırlık süresi (teslimat tarihi boş gelse bile geç teslimatı yakalar):
 *   "Wysyłka zazwyczaj w ciągu 6–7 miesięcy" → 181 gün · "2–3 tygodni" → 15 gün · "6–7 dni" → 7 gün
 *   "Genellikle 2–3 hafta içinde kargoya verilir" · "Versandfertig in 1 bis 2 Monaten"
 *   "Bu ürün 1 Ocak 2028 tarihinde piyasaya çıkacak" → tarih üzerinden gün sayısı
 * Kargo çıkışı sonrası en az 1 gün yol eklenir (1–2 gün → 2 gün, 6–7 gün → 7 gün > 6).
 */
const DISPATCH_DURATION =
  /(\d{1,2})\s*(?:(?:[-–]|bis|do)\s*\d{1,2}\s*)?(gün|hafta|ay|tag(?:en)?|woch(?:e|en)|monat(?:e|en)?|dzie[nń]|dni(?:ach)?|tydzie[nń]|tygodni(?:ach|e|a)?|miesi[aą]c(?:a|e|y)?|miesi[eę]cy)(?!\p{L})/iu;

export function dispatchDays(availability: string | null | undefined, scannedAt: Date | null | undefined) {
  if (!availability) return null;
  const byDate = deliveryDays(availability, scannedAt);
  const m = availability.toLowerCase().match(DISPATCH_DURATION);
  let byDur: number | null = null;
  if (m) {
    const n = Number(m[1]);
    const u = m[2];
    const mult = /^(ay|monat|miesi)/i.test(u) ? 30 : /^(hafta|woch|tydz|tygod)/i.test(u) ? 7 : 1;
    byDur = n * mult + 1;
  }
  if (byDate == null) return byDur;
  if (byDur == null) return byDate;
  return Math.max(byDate, byDur);
}
