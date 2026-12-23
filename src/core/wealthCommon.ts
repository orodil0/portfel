/** Wspólne drobiazgi wpisów majątku (oszczędności, kredyty): saldo z datą i kontrola pól. */

/** Saldo na dzień (RRRR-MM-DD), w walucie wpisu. */
export interface Balance { date: string; amount: number }

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z'))
export const round2 = (v: number) => Math.round(v * 100) / 100
export const dayDiff = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000)

/** Lista sald z datą: każdy wpis poprawny, jeden na dzień. Zwraca opisy błędów. */
export function balanceProblems(list: unknown, label = 'saldo'): string[] {
  if (!Array.isArray(list)) return ['brak historii sald']
  const out: string[] = [], seen = new Set<string>()
  list.forEach((b: unknown, i: number) => {
    if (!isObj(b) || !isDay(b.date) || !fin(b.amount) || b.amount < 0) { out.push(`${label} nr ${i + 1}: błędna data albo kwota`); return }
    if (seen.has(b.date)) out.push(`${label} nr ${i + 1}: drugi wpis z dnia ${b.date}`)
    seen.add(b.date)
  })
  return out
}
