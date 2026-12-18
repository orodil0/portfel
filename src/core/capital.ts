/**
 * #93: potwierdzone przez użytkownika wpłaty i wypłaty na rachunku znanym tylko z raportów brokera.
 * To wyłącznie historia kapitału – nie zmienia wyceny ani salda gotówki z raportu.
 * Trzy poziomy dokładności: operacja z datą, kwota za rok, suma do wskazanego dnia. Niższy poziom nie udaje wyższego:
 * wynik kwotowy od początku wystarczy z sumy, stopa w czasie (TWR, XIRR) wymaga dat.
 */
export interface CapitalEntry {
  /** day = operacja z datą (RRRR-MM-DD), year = kwota netto za rok (RRRR), upto = suma netto do dnia włącznie (RRRR-MM-DD). */
  mode: 'day' | 'year' | 'upto'
  when: string
  /** zł; wpłata dodatnia, wypłata ujemna. */
  amount: number
}
/** rachunek → wpisy. */
export type CapitalFlows = Record<string, CapitalEntry[]>

const DAY = /^\d{4}-\d{2}-\d{2}$/, YEAR = /^\d{4}$/

export function validEntry(e: unknown): e is CapitalEntry {
  const x = e as CapitalEntry
  return !!x && typeof x === 'object' && typeof x.amount === 'number' && isFinite(x.amount) && x.amount !== 0 && typeof x.when === 'string'
    && ((x.mode === 'year' && YEAR.test(x.when)) || ((x.mode === 'day' || x.mode === 'upto') && DAY.test(x.when) && !isNaN(Date.parse(x.when))))
}

/** Okres, który wpis pokrywa: [od, do] włącznie. */
const span = (e: CapitalEntry): [string, string] => e.mode === 'day' ? [e.when, e.when] : e.mode === 'year' ? [`${e.when}-01-01`, `${e.when}-12-31`] : ['0000-00-00', e.when]

/** Powody, dla których nowy wpis policzyłby te same pieniądze drugi raz (pusta lista = można dodać). */
export function capitalConflicts(entries: CapitalEntry[], next: CapitalEntry, today: string): string[] {
  const out: string[] = []
  if (!validEntry(next)) return ['Podaj poprawną datę albo rok i kwotę różną od zera.']
  const [a, b] = span(next)
  if (a > today) out.push('Data z przyszłości.')
  for (const e of entries) {
    const [c, d] = span(e)
    if (e.mode === 'day' && next.mode === 'day') continue // dwie operacje tego samego dnia są dozwolone
    if (a <= d && c <= b) out.push(`Pokrywa się z wpisem „${entryLabel(e)}” – te same pieniądze byłyby policzone dwa razy. Usuń jeden z nich albo zmień okres.`)
  }
  return out
}

export const entryLabel = (e: CapitalEntry) => e.mode === 'day' ? e.when.split('-').reverse().join('.') : e.mode === 'year' ? `rok ${e.when}` : `łącznie do ${e.when.split('-').reverse().join('.')}`

export interface Capital {
  /** Wpłaty minus wypłaty (zł). */
  net: number; deposits: number; withdrawals: number
  /** Wszystkie wpisy mają datę operacji – można liczyć TWR i XIRR. */
  dated: boolean
  /** Przepływy z datą (tylko wpisy „day”), rosnąco. */
  flows: { date: string; amount: number }[]
  /** Ostatni dzień objęty wpisami. */
  through: string
}

export function capitalOf(entries: CapitalEntry[] | undefined): Capital | null {
  const ok = (entries ?? []).filter(validEntry)
  if (!ok.length) return null
  const deposits = ok.reduce((s, e) => s + Math.max(0, e.amount), 0), withdrawals = ok.reduce((s, e) => s + Math.max(0, -e.amount), 0)
  return { net: deposits - withdrawals, deposits, withdrawals, dated: ok.every(e => e.mode === 'day'),
    flows: ok.filter(e => e.mode === 'day').map(e => ({ date: e.when, amount: e.amount })).sort((x, y) => x.date.localeCompare(y.date)),
    through: ok.map(e => span(e)[1]).sort().at(-1)! }
}

/**
 * #93 (weryfikacja 18.12): saldo z raportu obejmuje przepływy tylko do dnia raportu. Operacja z datą późniejszą niż ostatnia
 * wycena „czeka” – zestawiona ze starym saldem dałaby fikcyjną stratę (wpłata) albo zysk (wypłata). Do czasu nowszego stanu
 * nie wchodzi do kapitału, wyniku, TWR ani XIRR. Wpisy roczne i sumy „do dnia” nie mają daty operacji, więc ich nie dzielimy.
 */
export function settled(c: Capital, asOf: string): Capital & { pending: { date: string; amount: number }[] } {
  const day = asOf.slice(0, 10)
  const pending = c.flows.filter(f => f.date > day)
  if (!pending.length) return { ...c, pending }
  const out = pending.reduce((s, f) => s + Math.max(0, f.amount), 0), back = pending.reduce((s, f) => s + Math.max(0, -f.amount), 0)
  return { ...c, deposits: c.deposits - out, withdrawals: c.withdrawals - back, net: c.net - out + back, flows: c.flows.filter(f => f.date <= day), pending }
}
