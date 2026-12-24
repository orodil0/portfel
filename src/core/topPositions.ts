/** 18: największe pozycje na Pulpicie – stała liczba wierszy niezależnie od wielkości portfela. */
export interface TopPositions {
  /** Największe wycenione pozycje, malejąco według wartości (kwoty w groszach). */
  top: { name: string; cents: number }[]
  /** Wszystkie pozostałe wycenione pozycje razem; null, gdy ich nie ma. */
  rest: { count: number; cents: number } | null
  /** Suma wycenionych pozycji w groszach = suma `top` + `rest`, co do grosza. */
  totalCents: number
  /** Pozycje bez ceny – poza listą i sumą. */
  unpriced: number
}

/** Kwoty liczone w groszach każdej pozycji, żeby wiersze i „Pozostałe” sumowały się do „Razem” bez różnic zaokrągleń. */
export function topPositions(assets: { name: string; value: number | null }[], n = 5): TopPositions {
  const priced = assets.filter(a => a.value !== null).map(a => ({ name: a.name, cents: Math.round(a.value! * 100) }))
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'pl'))
  const top = priced.slice(0, n), others = priced.slice(n)
  return {
    top, rest: others.length ? { count: others.length, cents: others.reduce((s, a) => s + a.cents, 0) } : null,
    totalCents: priced.reduce((s, a) => s + a.cents, 0), unpriced: assets.length - priced.length,
  }
}
