/**
 * A02: strata z lat ubiegłych (art. 9 ust. 3 ustawy o PIT; broszura MF do PIT-38, część D).
 *
 * - Stratę odlicza się w 5 kolejnych latach: do 50% straty w roku albo jednorazowo do 5 mln zł w jednym z tych lat,
 *   a resztę do 50% w pozostałych. Odliczenie obniża tylko dochód ze zbycia i nie może go przekroczyć.
 * - Strata wyliczona z historii („aplikacja”) wchodzi do odliczeń dopiero po potwierdzeniu przez użytkownika: odliczyć można
 *   stratę wykazaną w złożonym zeznaniu, a historia w aplikacji bywa niepełna (decyzja właściciela z 19.12.2026).
 *   Zmiana kwoty po potwierdzeniu (np. import) wymaga ponownego potwierdzenia.
 * - Wpis „zeznanie” (kwota z PIT-38, np. obejmująca innych brokerów) zastępuje kandydata z historii i jest potwierdzony z definicji.
 * - Łańcuch liczony rok po roku, najstarsza strata pierwsza (wcześniej wygasa). Kwoty faktycznie odliczone w złożonych
 *   zeznaniach (`filed`) mają pierwszeństwo przed wyliczeniem.
 * - Jedna strata nie daje odliczeń większych od siebie: kwoty z zeznań są ograniczane do pozostałej części, a sprzeczny zapis
 *   (`lossConflict`) jest zgłaszany w ostrzeżeniach każdego roku.
 * - Strata już rozliczona w zeznaniach (w całości: `settled`, w części: kwota w `filed` albo `usedUnknown`) nie jest odliczana drugi raz:
 *   rozliczona część nie obniża podatku w żadnym wyliczeniu (PIT-38, symulacja sprzedaży, optymalizacja – wszystkie korzystają z tego łańcucha).
 * Szacunek, nie doradztwo podatkowe.
 */
import type { Loss } from './types'

export const CARRY_YEARS = 5
export const ONE_OFF_MAX = 5_000_000
/** Straty poniżej złotówki pomijamy. */
export const MIN_LOSS = 1
/** Dopuszczalna różnica między kwotą potwierdzoną a bieżącą kwotą z historii. */
const CONFIRM_TOLERANCE = 1
const r2 = (x: number) => Math.round(x * 100) / 100

/** Stary wpis { year, amount, usedBefore } = kwota z zeznania z częścią odliczoną w nieznanych latach. */
export function normLoss(l: Loss): Loss {
  if (l.origin) return l
  const { usedBefore, ...rest } = l
  return { ...rest, origin: 'zeznanie', ...(usedBefore ? { usedUnknown: usedBefore } : {}) }
}

export interface LossItem {
  year: number; amount: number; origin: 'aplikacja' | 'zeznanie'
  /** Czy strata wchodzi do odliczeń. */
  confirmed: boolean
  /** Strata z historii była potwierdzona w innej kwocie – wymaga ponownego potwierdzenia. */
  changedFrom?: number
  oneOff?: { year: number; amount: number }
  filed?: Record<number, number>
  usedUnknown: number
  /** Rozliczona w całości: bez roku – wcześniej, w nieznanych latach; z rokiem – resztę odliczono w zeznaniu za ten rok. */
  settledAll?: { year?: number }
}

/**
 * Straty brane pod uwagę: wpisy „zeznanie” oraz kandydaci z historii (rok → kwota straty) z ustawieniami zapisanymi dla danego roku.
 * @param assumeConfirmed symulacja („gdyby wszystko było zwykłe”): kandydaci liczą się bez potwierdzenia.
 */
export function lossItems(rows: Loss[], candidates: Map<number, number>, assumeConfirmed = false): LossItem[] {
  const saved = new Map(rows.map(normLoss).map(l => [l.year, l]))
  const out: LossItem[] = []
  for (const year of new Set([...saved.keys(), ...candidates.keys()])) {
    const row = saved.get(year), cand = candidates.get(year)
    const extras = { oneOff: row?.oneOff, filed: row?.filed, usedUnknown: Math.max(0, row?.usedUnknown ?? 0), ...(row?.settled?.all ? { settledAll: { year: row.settled.year } } : {}) }
    if (row?.origin === 'zeznanie') { if (row.amount >= MIN_LOSS) out.push({ year, amount: r2(row.amount), origin: 'zeznanie', confirmed: true, ...extras }); continue }
    if (cand === undefined || cand < MIN_LOSS) continue
    // strata oznaczona jako rozliczona w całości nie czeka na potwierdzenie: nic z niej nie zostaje, także po zmianie kwoty w historii
    if (row?.settled?.all) { out.push({ year, amount: r2(cand), origin: 'aplikacja', confirmed: true, ...extras }); continue }
    const ok = row?.confirmedAmount !== undefined && Math.abs(row.confirmedAmount - cand) <= CONFIRM_TOLERANCE
    out.push({ year, amount: r2(cand), origin: 'aplikacja', confirmed: assumeConfirmed || ok,
      ...(row?.confirmedAmount !== undefined && !ok ? { changedFrom: row.confirmedAmount } : {}), ...extras })
  }
  return out.sort((a, b) => a.year - b.year)
}

/**
 * Sprzeczny zapis jednej straty (#213): odliczenia zapisane po roku, w którym rozliczono ją w całości, albo suma zapisanych odliczeń
 * większa od straty. Łańcuch liczy wtedy najwyżej kwotę straty, a opis trafia do ostrzeżeń każdego roku. Zwraca opis albo undefined.
 */
export function lossConflict(i: Pick<LossItem, 'year' | 'amount' | 'filed' | 'usedUnknown' | 'settledAll'>): string | undefined {
  const filed = Object.entries(i.filed ?? {}).map(([y, v]) => [+y, Math.max(0, v)] as const).filter(([, v]) => v > 0).sort((a, b) => a[0] - b[0])
  const zł = (x: number) => `${r2(x).toFixed(2).replace('.', ',')} zł`
  const tail = ' Aplikacja liczy najwyżej kwotę straty – popraw wpisy tej straty.'
  if (i.settledAll) {
    const sy = i.settledAll.year, late = filed.filter(([y]) => sy === undefined || y > sy)
    if (late.length) return `strata z ${i.year} r.: oznaczona jako rozliczona w całości ${sy === undefined ? 'wcześniej' : `w zeznaniu za ${sy} r.`}, a zapisano też odliczenia: ${late.map(([y, v]) => `${zł(v)} za ${y} r.`).join(', ')}.${tail}`
  }
  const sum = Math.max(0, i.usedUnknown ?? 0) + filed.reduce((a, [, v]) => a + v, 0)
  if (sum > i.amount + 0.005) return `strata z ${i.year} r.: zapisane odliczenia z zeznań (${zł(sum)}) przekraczają stratę (${zł(i.amount)}).${tail}`
  return undefined
}

export interface LossChain {
  /** Odliczenie w roku `t` (suma ze wszystkich strat). */
  deduction(t: number): number
  /** Ile straty z roku `lossYear` odliczono w roku `t`. */
  used(lossYear: number, t: number): number
  /** Ile straty z roku `lossYear` odliczono przed rokiem `t` (razem z częścią z nieznanych lat). */
  usedBefore(lossYear: number, t: number): number
  /** Ostrzeżenia dla roku `t`: kwoty z zeznania przekraczające limity, sprzeczne ustawienia. */
  warnings(t: number): string[]
}

/**
 * Łańcuch odliczeń do roku `upTo` włącznie. `income(t)` – dochód ze zbycia w roku t przed odliczeniem strat (może być ujemny).
 * W roku t dostępne są potwierdzone straty z lat t−5…t−1. Limit jednej straty w roku: przy wybranym odliczeniu jednorazowym
 * w tym roku min(kwota jednorazowa, 5 mln, pozostało), w innym roku min(50% straty, pozostało). Suma ≤ max(0, dochód).
 * Strata z kwotą z zeznania za rok t (`filed`) albo rozliczona do końca w roku t przyjmuje dokładnie tę kwotę; pozostałe straty
 * liczone są z dochodu, który po tych kwotach został.
 */
export function lossChain(items: LossItem[], income: (t: number) => number, upTo: number): LossChain {
  const use = new Map<string, number>(), warn = new Map<number, string[]>(), total = new Map<number, number>()
  const k = (y: number, t: number) => `${y}:${t}`
  const before = (i: LossItem, t: number) => {
    let s = i.usedUnknown
    for (let y = i.year + 1; y < t; y++) s += use.get(k(i.year, y)) ?? 0
    // rozliczona w całości: bez roku – od początku nic nie zostaje; z rokiem – nic nie zostaje po tym roku
    if (i.settledAll && (i.settledAll.year === undefined || i.settledAll.year < t)) s = Math.max(s, i.amount)
    return s
  }
  const live = items.filter(i => i.confirmed)
  // sprzeczne zapisy: ostrzeżenie w każdym roku, nie tylko w roku konfliktu
  const standing = new Map<LossItem, string>()
  for (const i of live) { const c = lossConflict(i); if (c) standing.set(i, c) }
  const first = Math.min(...live.map(i => i.year), upTo)
  for (let t = first + 1; t <= upTo; t++) {
    const avail = live.filter(i => i.year >= t - CARRY_YEARS && i.year <= t - 1)
    if (!avail.length) continue
    const room0 = Math.max(0, income(t)), notes: string[] = []
    let sum = 0
    // 1) kwoty znane z zeznań: wpisane odliczenie za ten rok albo „resztę rozliczono w tym roku” – brane dokładnie
    const fixed = new Set<LossItem>()
    for (const i of avail) {
      const left = Math.max(0, i.amount - before(i, t)), closing = i.settledAll?.year === t
      if (i.filed?.[t] === undefined && !closing) continue
      fixed.add(i)
      // kwota z zeznania nigdy nie przekracza pozostałej części straty: jedna strata nie da odliczeń większych od siebie (#213)
      const asked = closing ? left : Math.max(0, i.filed![t]), v = Math.min(asked, left)
      if (i.oneOff?.year === t) notes.push(`strata z ${i.year} r.: dla ${t} r. wpisano kwotę z zeznania – wybrane odliczenie jednorazowe nie jest stosowane`)
      if (asked > left + 0.005) { if (!standing.has(i)) notes.push(`strata z ${i.year} r.: kwota z zeznania za ${t} r. przekracza pozostałą część straty – policzono ${r2(left).toFixed(2).replace('.', ',')} zł`) }
      else if (v > 0.5 * i.amount + 0.005) notes.push(`strata z ${i.year} r.: kwota z zeznania za ${t} r. przekracza 50% straty (odliczenie jednorazowe?)`)
      if (v) use.set(k(i.year, t), r2(v))
      sum += v
    }
    if (sum > room0 + 0.005) notes.push(`odliczenia z zeznania za ${t} r. przekraczają dochód z historii w aplikacji`)
    // 2) pozostałe straty: wyliczenie z dochodu, który został po kwotach z zeznań, najstarsza pierwsza
    let room = room0 - sum
    for (const i of avail) {
      if (room <= 0) break
      if (fixed.has(i)) continue
      const left = Math.max(0, i.amount - before(i, t))
      const limit = i.oneOff?.year === t ? Math.min(i.oneOff.amount, ONE_OFF_MAX, left) : Math.min(0.5 * i.amount, left)
      const take = r2(Math.max(0, Math.min(limit, room)))
      if (take) { use.set(k(i.year, t), take); room -= take; sum += take }
    }
    total.set(t, r2(sum))
    if (notes.length) warn.set(t, notes)
  }
  return {
    deduction: t => total.get(t) ?? 0,
    used: (y, t) => use.get(k(y, t)) ?? 0,
    usedBefore: (y, t) => { const i = items.find(x => x.year === y); return i ? r2(before(i, t)) : 0 },
    warnings: t => [...[...standing].filter(([i]) => i.year < t).map(([, c]) => c), ...(warn.get(t) ?? [])],
  }
}

/** Sprawdzenie pól straty (formularz i kopia). Zwraca opisy błędów. */
export function lossProblems(l: Record<string, any>): string[] {
  const out: string[] = [], fin = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
  if (!Number.isInteger(l.year)) out.push('rok nie jest liczbą całkowitą')
  if (!fin(l.amount) || l.amount < 0) out.push('kwota nie jest liczbą nieujemną')
  for (const f of ['usedBefore', 'usedUnknown', 'confirmedAmount']) if (l[f] !== undefined && (!fin(l[f]) || l[f] < 0)) out.push(`pole ${f} nie jest liczbą nieujemną`)
  if (l.origin !== undefined && l.origin !== 'aplikacja' && l.origin !== 'zeznanie') out.push('nieznane źródło straty')
  if (l.oneOff !== undefined) {
    const o = l.oneOff
    if (!o || typeof o !== 'object' || !Number.isInteger(o.year) || !fin(o.amount) || o.amount <= 0) out.push('odliczenie jednorazowe: błędny rok albo kwota')
    else {
      if (o.amount > ONE_OFF_MAX) out.push('odliczenie jednorazowe przekracza 5 000 000 zł')
      if (Number.isInteger(l.year) && (o.year < l.year + 1 || o.year > l.year + CARRY_YEARS)) out.push(`odliczenie jednorazowe poza latami ${l.year + 1}–${l.year + CARRY_YEARS}`)
    }
  }
  if (l.settled !== undefined) {
    const st = l.settled
    if (!st || typeof st !== 'object' || st.all !== true || (st.year !== undefined && !Number.isInteger(st.year))) out.push('strata rozliczona: błędny zapis')
    else if (st.year !== undefined && Number.isInteger(l.year) && (st.year < l.year + 1 || st.year > l.year + CARRY_YEARS)) out.push(`strata rozliczona: rok poza latami ${l.year + 1}–${l.year + CARRY_YEARS}`)
  }
  if (l.filed !== undefined) {
    if (!l.filed || typeof l.filed !== 'object' || Array.isArray(l.filed)) out.push('odliczenia z zeznań: błędny zapis')
    else for (const [y, v] of Object.entries(l.filed)) if (!/^\d{4}$/.test(y) || !fin(v) || (v as number) < 0) out.push(`odliczenie z zeznania za ${y}: błędna kwota`)
  }
  return out
}
