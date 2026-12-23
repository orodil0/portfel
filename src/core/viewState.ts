/** #04: zapamiętany widok pulpitu. Każda wartość z pamięci przeglądarki jest sprawdzana; nieznana wraca do domyślnej. */
export interface ViewChoices<P extends string, B extends string> { period: P; bench: B; ccy: string; mapMode: 'buy' | 'period' }
export interface ViewAllowed<P extends string, B extends string> { periods: readonly P[]; benchmarks: readonly B[]; currencies: readonly string[]; defaults: ViewChoices<P, B> }
export const VIEW_VERSION = 1

export function sanitizeView<P extends string, B extends string>(raw: unknown, a: ViewAllowed<P, B>): ViewChoices<P, B> {
  let v: Record<string, unknown> = {}
  try { const p = typeof raw === 'string' ? JSON.parse(raw) : raw; if (p && typeof p === 'object' && (p as { v?: unknown }).v === VIEW_VERSION) v = p as Record<string, unknown> } catch { /* uszkodzony zapis */ }
  const one = <T extends string>(x: unknown, list: readonly T[], def: T) => (list as readonly unknown[]).includes(x) ? x as T : def
  return {
    period: one(v.period, a.periods, a.defaults.period), bench: one(v.bench, a.benchmarks, a.defaults.bench),
    ccy: one(v.ccy, a.currencies, a.defaults.ccy), mapMode: one(v.mapMode, ['buy', 'period'] as const, a.defaults.mapMode),
  }
}

/** Własny początek okresu: data RRRR-MM-DD, nie z przyszłości. */
export const validFrom = (x: unknown, today: string) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x)) && x <= today ? x : null

/** Scala zapisane filtry z domyślnymi: tylko znane pola o zgodnym typie. */
export function sanitizeFilters<T extends object>(raw: unknown, defaults: T): T {
  const out = { ...defaults } as Record<string, unknown>
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (p && typeof p === 'object') for (const k of Object.keys(out)) if (typeof (p as Record<string, unknown>)[k] === typeof out[k]) out[k] = (p as Record<string, unknown>)[k]
  } catch { /* uszkodzony zapis */ }
  return out as T
}
