/**
 * Dzień kalendarzowy według zegara urządzenia (RRRR-MM-DD). „Dzisiaj” w formularzach i limitach dat to dzień użytkownika,
 * nie dzień UTC: w Polsce przez godzinę (zimą) albo dwie (latem) po północy dzień UTC to jeszcze wczoraj (#202).
 */
export function localDay(d: Date = new Date()): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
