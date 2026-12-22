/** Rozbicie „Skąd ten wynik”: pozycje dzielone na zwiększające i zmniejszające według znaku kwoty (#162). Matematyka wyniku bez zmian – tu tylko układ i zaokrąglenia. */
export interface SplitItem { label: string; v: number; hint?: string }
export interface Split {
  plus: SplitItem[]; minus: SplitItem[]
  /** Sumy kolumn z kwot zaokrąglonych do groszy (pozycje „Zaokrąglenia” wliczone), więc to, co widać, sumuje się co do grosza. */
  plusSum: number; minusSum: number
  /** plusSum − minusSum; zgodne z `total` zaokrąglonym do groszy. */
  net: number
}
export const cents = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/**
 * @param items pozycje ze znakiem (zwrot opłaty to dodatnia pozycja w „plusie”); zera są pomijane
 * @param total dokładna suma wszystkich pozycji (np. wynik z kafla) – gdy zaokrąglone składniki sumują się inaczej, dopisujemy pozycję „Zaokrąglenia”
 */
export function splitItems(items: SplitItem[], total: number): Split {
  const r = items.map(i => ({ ...i, v: cents(i.v) })).filter(i => Math.abs(i.v) >= 0.005)
  const sum = r.reduce((s, i) => s + i.v, 0)
  const d = cents(cents(total) - sum)
  if (Math.abs(d) >= 0.005) r.push({ label: 'Zaokrąglenia', v: d, hint: 'składniki pokazane co do grosza sumują się inaczej niż suma dokładna' })
  const plus = r.filter(i => i.v > 0), minus = r.filter(i => i.v < 0).map(i => ({ ...i, v: -i.v }))
  const plusSum = cents(plus.reduce((s, i) => s + i.v, 0)), minusSum = cents(minus.reduce((s, i) => s + i.v, 0))
  return { plus, minus, plusSum, minusSum, net: cents(plusSum - minusSum) }
}
