/** Wspólny interfejs konektorów danych rynkowych. Każdy działa w przeglądarce (CORS) albo przez własny serwer pośredniczący. */
export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>
export interface Point { date: string; value: number }          // YYYY-MM-DD lub YYYY-MM
export interface Series { id: string; label: string; currency?: string; unit: 'price' | 'index'; points: Point[]; source: string; fetchedAt: string
  /** Wersja metody ceny w pliku notowań (#66): 2 = kurs zamknięcia bez korekty dywidendowej. Brak = starsza seria, możliwa korekta. */
  method?: number
  /** Podziały akcji (data, stosunek nowe:stare) – kurs sprzed podziału jest przeliczony na nowe sztuki. */
  splits?: { date: string; ratio: number }[] }
export interface SeriesSource {
  id: string
  label: string
  /** Pobiera szereg od daty `from` (włącznie). */
  series(symbol: string, from: string, f: Fetcher): Promise<Series>
}
export const today = () => new Date().toISOString().slice(0, 10)
export async function getJson(f: Fetcher, url: string) {
  const r = await f(url)
  if (!r.ok) throw new Error(`${url.split('?')[0]}: HTTP ${r.status}`)
  return r.json()
}
