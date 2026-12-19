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

const pl = (d: string) => d.slice(0, 10).split('-').reverse().join('.')

/**
 * #93 etap 2: potwierdzenie kompletności historii wpłat rachunku – „wpisy obejmują wszystkie wpłaty i wypłaty od założenia do dnia `through`”.
 * `sig` to odcisk wpisów objętych potwierdzeniem: każda ich zmiana unieważnia potwierdzenie (ponowna ocena).
 * `zero` – osobne potwierdzenie, że do dnia `through` nie było żadnych wpłat ani wypłat (wpis o kwocie 0 jest niedozwolony).
 */
export interface CapitalConfirmation { through: string; at: string; sig: string; zero?: boolean }
/** rachunek → potwierdzenie. */
export type CapitalConfirmed = Record<string, CapitalConfirmation>
export const validConfirmation = (x: unknown): x is CapitalConfirmation => { const c = x as CapitalConfirmation
  return !!c && typeof c === 'object' && typeof c.through === 'string' && DAY.test(c.through) && typeof c.at === 'string' && typeof c.sig === 'string' && (c.zero === undefined || typeof c.zero === 'boolean') }
/** Odcisk wpisów, których okres kończy się najpóźniej w dniu `through`. */
export const capitalSig = (entries: CapitalEntry[] | undefined, through: string) =>
  (entries ?? []).filter(validEntry).filter(e => span(e)[1] <= through).map(e => `${e.mode}:${e.when}:${e.amount}`).sort().join('|')
export const confirmCapital = (entries: CapitalEntry[] | undefined, through: string, at: string): CapitalConfirmation => {
  const sig = capitalSig(entries, through)
  return { through, at, sig, ...((entries ?? []).filter(validEntry).length ? {} : { zero: true }) }
}
/** Czego brakuje potwierdzeniu wobec wyceny z dnia `day` (null = potwierdzenie ważne). */
function confirmationGap(entries: CapitalEntry[], day: string, conf: CapitalConfirmation | undefined): string | null {
  if (!conf) return `kompletność wpisów jest niepotwierdzona – potwierdź, że obejmują wszystkie wpłaty i wypłaty od założenia rachunku do ${pl(day)}, albo dopisz brakujące`
  if (conf.sig !== capitalSig(entries, conf.through)) return `wpisy zmieniły się po potwierdzeniu kompletności (do ${pl(conf.through)}) – potwierdź ponownie`
  if (conf.through < day) return `potwierdzenie kompletności obejmuje okres do ${pl(conf.through)}, a ostatnia wycena jest z ${pl(day)} – dopisz wpłaty i wypłaty z okresu ${pl(conf.through)}–${pl(day)} albo potwierdź, że ich nie było`
  return null
}
export interface Coverage {
  /** Rachunek z raportów może wejść do wyniku: wpisy są w całości pokryte ostatnią wyceną i co najmniej jeden jest potwierdzony. */
  ok: boolean
  /** Kapitał potwierdzony na dzień wyceny (bez operacji oczekujących) – tylko gdy `ok`. */
  capital: (Capital & { pending: { date: string; amount: number }[] }) | null
  /** Operacje z datą późniejszą niż wycena – czekają na nowszy stan (także gdy rachunek jest poza wynikiem). */
  pending: { date: string; amount: number }[]
  /** Czego brakuje, żeby rachunek wszedł do wyniku – z zakresem dat. Puste przy `ok` i przy braku wpisów. */
  missing: string[]
}
/**
 * #93 „B etapami”, etap 1 (3/4 audytora, 19.12): JEDNA reguła dla kafla wyniku, karty wpłat i wykresu.
 * Wycena z raportu obejmuje przepływy tylko do swojego dnia, więc do wyniku wolno wziąć rachunek dopiero wtedy, gdy wycena
 * pokrywa cały zakres wpisów:
 *  – operacja z datą późniejszą niż wycena czeka (jak dotąd); jeśli po jej odliczeniu nie zostaje żaden potwierdzony wpis, rachunek jest poza wynikiem,
 *  – kwota za rok obejmuje okres do 31 grudnia włącznie: pokrywa ją dopiero wycena z 31.12 albo późniejsza – bez tolerancji dni i bez dzielenia proporcjonalnego,
 *  – suma „do dnia” jest pokryta, gdy ten dzień nie jest późniejszy niż wycena.
 * Poza wynikiem rachunek zachowuje się jak bez wpisów: wartość jest w portfelu, ale nie tworzy zysku ani straty.
 */
export function coverage(entries: CapitalEntry[] | undefined, asOf: string, conf?: CapitalConfirmation): Coverage {
  const c = capitalOf(entries)
  const day = asOf.slice(0, 10)
  if (!c) {
    // etap 2: brak wpisów to nie zero – kapitał 0 zł wymaga osobnego, jawnego potwierdzenia
    if (!conf?.zero) return { ok: false, capital: null, pending: [], missing: [] }
    const gap = confirmationGap([], day, conf)
    return gap ? { ok: false, capital: null, pending: [], missing: [gap] }
      : { ok: true, capital: { net: 0, deposits: 0, withdrawals: 0, dated: true, flows: [], through: conf.through, pending: [] }, pending: [], missing: [] }
  }
  const st = settled(c, asOf), missing: string[] = []
  for (const e of (entries ?? []).filter(validEntry)) {
    const end = span(e)[1]
    if (e.mode === 'year' && end > day) missing.push(`kwota za rok ${e.when} obejmuje okres do ${pl(end)}, a ostatnia wycena jest z ${pl(day)} – potrzebna wycena z ${pl(end)} albo późniejsza, albo zamiast kwoty rocznej suma do dnia wyceny`)
    if (e.mode === 'upto' && end > day) missing.push(`suma do ${pl(end)} obejmuje dni po ostatniej wycenie (${pl(day)}) – potrzebna wycena z ${pl(end)} albo późniejsza, albo suma do dnia wyceny`)
  }
  const confirmed = (entries ?? []).filter(validEntry).some(e => span(e)[1] <= day)
  // etap 2: pokryty zakres to za mało – pojedynczy wpis nie dowodzi, że nie było innych wpłat; potrzebne potwierdzenie kompletności
  const gap = confirmationGap((entries ?? []).filter(validEntry), day, conf?.zero ? undefined : conf)
  if (!missing.length && confirmed && gap) missing.push(gap)
  if (!missing.length && !confirmed) missing.push(`wszystkie wpisane operacje są późniejsze niż ostatnia wycena (${pl(day)}) – potrzebna nowsza wycena rachunku albo wpłaty sprzed ${pl(day)}`)
  const ok = missing.length === 0
  return { ok, capital: ok ? st : null, pending: st.pending, missing }
}
