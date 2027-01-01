/**
 * #318: koszt nabycia przejęty z innych raportów rachunku wynika z CAŁEGO zestawu obowiązujących raportów, a nie z kolejności
 * wczytania. Ta sama funkcja liczy go przy imporcie i przy „Cofnij import”. Bez dostępu do bazy.
 *
 * Reguła:
 * 1. Własny koszt wiersza bieżącego (najnowszego) raportu zostaje; tu liczymy tylko wiersze bez kosztu.
 * 2. Źródłem jest raport tego samego rachunku z tym samym papierem i liczbą sztuk, o ile między nim a raportem bieżącym żaden
 *    raport nie pokazuje zmiany: brak papieru, inna liczba sztuk albo wiersze, których nie da się przypisać, przerywają ciągłość.
 * 3. Zgodne źródła dają koszt pewny (do sprawdzenia tylko, gdy wiersz ma numer ISIN, a żadne źródło go nie podaje). Rozbieżne: kwota z najnowszego, do sprawdzenia. Dwie różne kwoty z tej samej chwili: brak kosztu.
 *    Do sprawdzenia także, gdy obok źródła stoi wiersz bez numeru o tej samej liczbie sztuk i innym koszcie (`rival`), oraz własny
 *    koszt, dla którego raport z tej samej chwili podaje inną kwotę (`clashes`).
 * 4. Wiersze dopasowujemy jeden do jednego w obrębie jednego raportu: po numerze ISIN, a bez numeru tylko wtedy, gdy symbol
 *    w całym zestawie oznacza jeden papier (jeden numer ISIN i w żadnym raporcie dwóch wierszy, które mogłyby być różnymi papierami).
 * 5. Koszt 0 jest kosztem, nie brakiem.
 */
import type { Snapshot, SnapshotPos } from './types'

/** Wiersz raportu: symbol, liczba sztuk, koszt z pliku (null = plik go nie podaje), ISIN z pliku ('' = brak). */
export type ReportRow = [symbol: string, quantity: number, cost: number | null, isin: string]
/** Raport z jednego importu: identyfikator pozycji dziennika, chwila raportu, wszystkie wiersze. */
export interface ReportSource { id: string; asOf: string; rows: ReportRow[] }
/** Koszt wyznaczony dla wiersza bez własnego kosztu. `check` = rozbieżne źródła, kwota do sprawdzenia. */
export interface Derived { cost: number; isin: string; check: boolean }

const up = (s: string | undefined) => (s ?? '').trim().toUpperCase()
/** ISIN, który pozycja ma z własnego pliku (przeniesiony z innego raportu nim nie jest). */
export const ownIsin = (p: Pick<SnapshotPos, 'isin' | 'isinCarried'>) => (p.isinCarried ? '' : up(p.isin))
const sameQty = (a: number, b: number) => Math.abs(a - b) < 1e-9

/** Wiersze raportu tak, jak podał je plik: bez kosztu i numeru przejętych z innych raportów. */
export const rowsOf = (positions: SnapshotPos[]): ReportRow[] => positions.map(p => [p.symbol, p.quantity, p.costCarried ? null : p.cost, ownIsin(p)])

/** Pozycje bez tego, co dopisano z innych raportów (koszt, jego pochodzenie, ISIN). */
export function bare(positions: SnapshotPos[]): SnapshotPos[] {
  return positions.map(p => {
    const { costCarried, costIsin: _i, costUncertain: _u, isinCarried, ...rest } = p
    if (isinCarried) delete rest.isin
    return costCarried ? { ...rest, cost: null } : rest
  })
}

/** Symbole, które w zestawie oznaczają jeden papier: najwyżej jeden numer ISIN i żaden raport nie ma dwóch wierszy bez wspólnego numeru. */
function singlePaper(reports: ReportRow[][]): (symbol: string) => boolean {
  const isins = new Map<string, Set<string>>(), mixed = new Set<string>()
  for (const rows of reports) {
    const by = new Map<string, ReportRow[]>()
    for (const r of rows) { (by.get(r[0]) ?? by.set(r[0], []).get(r[0])!).push(r); if (r[3]) (isins.get(r[0]) ?? isins.set(r[0], new Set()).get(r[0])!).add(r[3]) }
    for (const [symbol, list] of by) if (list.length > 1 && !(list[0]![3] && list.every(r => r[3] === list[0]![3]))) mixed.add(symbol)
  }
  return symbol => !mixed.has(symbol) && (isins.get(symbol)?.size ?? 0) <= 1
}

/**
 * Wiersz bieżący z numerem ISIN przy raporcie, w którym obok jego odpowiednika stoi wiersz bez numeru o tej samej liczbie sztuk
 * i innym koszcie (albo bez kosztu), a raport bieżący tego wiersza nie wyjaśnia: to on mógł być tym papierem. Wiersz z innym,
 * znanym numerem niczego nie podważa.
 */
function rival(mine: ReportRow[], theirs: ReportRow[], p: ReportRow, q: ReportRow): boolean {
  if (!p[3]) return false
  const blank = (rows: ReportRow[]) => rows.filter(r => !r[3] && sameQty(r[1], p[1]))
  const other = blank(theirs).filter(r => r !== q && r[2] !== q[2])
  return other.length > blank(mine).length
}

/**
 * Dopasowanie wierszy jednego symbolu: raport bieżący ↔ jeden inny raport. Zwraca wiersz źródła dla każdego dopasowanego wiersza
 * bieżącego; wiersz bez wpisu w wyniku nie ma w tym raporcie odpowiednika (ciągłość przerwana).
 */
function pair(mine: ReportRow[], theirs: ReportRow[], single: boolean): Map<ReportRow, ReportRow> {
  const out = new Map<ReportRow, ReportRow>(), rows = new Set(mine), sources = new Set(theirs)
  // 1. ten sam numer ISIN i liczba sztuk
  for (const p of mine) {
    if (!p[3] || !rows.has(p)) continue
    const a = [...rows].filter(x => x[3] === p[3] && sameQty(x[1], p[1])), b = [...sources].filter(x => x[3] === p[3] && sameQty(x[1], p[1]))
    if (!b.length) continue
    // kilka partii tego samego papieru o tej samej liczbie sztuk: wolno tylko wtedy, gdy nie trzeba zgadywać, która jest która
    // (różne kwoty przechodzą tylko, gdy źródeł jest tyle co wierszy, żaden wiersz nie ma kosztu, a każde źródło ma: suma jest pewna)
    const equal = b.every(x => x[2] === b[0]![2]), whole = b.length === a.length && a.every(x => x[2] === null) && b.every(x => x[2] !== null)
    if (b.length < a.length || (b.length > 1 && !equal && !whole)) { for (const x of a) rows.delete(x); for (const x of b) sources.delete(x); continue }
    const sorted = [...b].sort((x, y) => (x[2] ?? 0) - (y[2] ?? 0))
    a.forEach((x, i) => { out.set(x, sorted[i]!); rows.delete(x); sources.delete(sorted[i]!) })
  }
  // 2. bez numeru po którejś stronie: tylko gdy symbol oznacza jeden papier i po obu stronach został jeden wiersz o tej liczbie sztuk
  if (single) for (const p of [...rows]) {
    const a = [...rows].filter(x => sameQty(x[1], p[1])), b = [...sources].filter(x => sameQty(x[1], p[1]))
    if (a.length === 1 && b.length === 1) { out.set(p, b[0]!); rows.delete(p); sources.delete(b[0]!) }
  }
  return out
}

/**
 * Koszt dla wierszy raportu bieżącego, które własnego nie mają. `current` – wiersze z pliku (`rowsOf`), `sources` – pozostałe
 * obowiązujące raporty rachunku (raport bieżący może być wśród nich: niczego nie zmienia). Raporty późniejsze niż bieżący są pomijane.
 */
export function deriveCosts(asOf: string, current: ReportRow[], sources: ReportSource[]): Map<ReportRow, Derived> {
  const out = new Map<ReportRow, Derived>()
  const older = sources.filter(s => s.asOf <= asOf).sort((a, b) => b.asOf.localeCompare(a.asOf) || a.id.localeCompare(b.id))
  const single = singlePaper([current, ...older.map(s => s.rows)])
  for (const symbol of new Set(current.filter(r => r[2] === null).map(r => r[0]))) {
    const mine = current.filter(r => r[0] === symbol)
    const pairs = older.map(s => { const rows = s.rows.filter(r => r[0] === symbol); return { s, rows, m: pair(mine, rows, single(symbol)) } })
    for (const p of mine) {
      if (p[2] !== null) continue
      // od najnowszego raportu wstecz, do pierwszego, w którym tego wiersza nie da się wskazać
      const found: { at: string; id: string; cost: number; isin: string }[] = []
      // konkurencyjny wiersz bez numeru liczy się do pierwszego raportu z kosztem włącznie
      let rivals = false
      // #318: raporty z jednej chwili to jedna grupa – najpierw ciągłość w każdym z nich, dopiero potem koszty, więc wynik
      // nie zależy od tego, który z nich stoi w zestawie pierwszy
      for (let i = 0; i < pairs.length;) {
        const group = pairs.filter(x => x.s.asOf === pairs[i]!.s.asOf)
        i += group.length
        if (group.some(x => !x.m.has(p))) break
        if (!found.length && group.some(x => rival(mine, x.rows, p, x.m.get(p)!))) rivals = true
        for (const { s, m } of group) { const q = m.get(p)!; if (q[2] !== null) found.push({ at: s.asOf, id: s.id, cost: q[2], isin: q[3] }) }
      }
      if (!found.length) continue
      // dopasowanie pilnuje tożsamości, więc numery źródeł są zgodne; wystarczy, że podaje go którekolwiek
      const isinOf = (list: typeof found) => list.find(f => f.isin)?.isin ?? ''
      // wiersz z własnym numerem, a żadne źródło numeru nie podaje: tożsamości nie da się potwierdzić – kwota do sprawdzenia
      const blind = (list: typeof found) => !!p[3] && !isinOf(list)
      if (found.every(f => f.cost === found[0]!.cost)) { out.set(p, { cost: found[0]!.cost, isin: isinOf(found), check: rivals || blind(found) }); continue }
      const newest = found.filter(f => f.at === found[0]!.at)
      if (!newest.every(f => f.cost === newest[0]!.cost)) continue
      out.set(p, { cost: newest[0]!.cost, isin: isinOf(newest), check: true })
    }
  }
  return out
}

/**
 * Raport z tej samej chwili co bieżący podaje dla tego samego papieru i liczby sztuk inny własny koszt: który jest prawdziwy,
 * zależałoby od kolejności wczytania. Porównujemy komplety kwot, więc dwa identyczne raporty nie dają znaku.
 */
function clashes(asOf: string, current: ReportRow[], sources: ReportSource[]): Set<ReportRow> {
  const out = new Set<ReportRow>(), same = sources.filter(s => s.asOf === asOf)
  if (!same.length) return out
  const single = singlePaper([current, ...same.map(s => s.rows)])
  const costsOf = (rows: ReportRow[], p: ReportRow) => rows
    .filter(r => r[0] === p[0] && sameQty(r[1], p[1]) && r[2] !== null && (r[3] === p[3] || (single(p[0]) && (!r[3] || !p[3]))))
    .map(r => r[2]!).sort((a, b) => a - b).join(' ')
  for (const p of current) {
    if (p[2] === null) continue
    const mine = costsOf(current, p)
    if (same.some(s => { const theirs = costsOf(s.rows, p); return !!theirs && theirs !== mine })) out.add(p)
  }
  return out
}

/** Numer ISIN dla wierszy bez numeru: jedyny, jaki zestaw raportów podaje dla symbolu (jak dotąd; o koszcie nie przesądza). */
function isinFor(current: ReportRow[], sources: ReportSource[], extra: SnapshotPos[]): (symbol: string) => string {
  const by = new Map<string, Set<string>>()
  const add = (symbol: string, isin: string) => { if (isin) (by.get(symbol) ?? by.set(symbol, new Set()).get(symbol)!).add(isin) }
  for (const r of current) add(r[0], r[3])
  for (const s of sources) for (const r of s.rows) add(r[0], r[3])
  for (const p of extra) add(p.symbol, up(p.isin))
  return symbol => { const set = by.get(symbol); return set?.size === 1 ? [...set][0]! : '' }
}

/** Kwota przejęta dawniej, której pełny zestaw raportów nie tłumaczy: symbol, liczba sztuk, kwota, ISIN ('' = nieznany). */
export type KeptCost = [symbol: string, quantity: number, cost: number, isin: string]


/**
 * Raport rachunku z kosztami wyznaczonymi z zestawu. `snap` – raport, który ma zostać zapisany (to, co dopisano mu wcześniej
 * z innych raportów, jest liczone od nowa), `sources` – obowiązujące raporty rachunku z pełnymi wierszami.
 *
 * Starsze dane: `kept` to kwoty przejęte, zanim dziennik zapisywał pełne wiersze (albo ze źródła, którego w dzienniku już nie ma).
 * Nie przeliczamy ich: kwota zostaje przy swoim wierszu, oznaczona do sprawdzenia – chyba że zestaw daje dokładnie tę samą kwotę.
 * `isins` – pozycje, których numery ISIN wolno przenieść jak dawniej (poprzedni stan rachunku ze starszych danych).
 */
export function withCosts(snap: Snapshot, sources: ReportSource[], kept: KeptCost[] = [], isins: SnapshotPos[] = [], older: ReportRow[][] = []): Snapshot {
  const positions = bare(snap.positions), rows = rowsOf(positions)
  const derived = deriveCosts(snap.asOf, rows, sources)
  // starszy wpis dziennika (bez chwili raportu) nie jest źródłem, ale gdy podaje dla symbolu coś innego niż wyznaczona kwota
  // – inny koszt, inną liczbę sztuk, inny albo niejednoznaczny papier – kwota jest najwyżej do sprawdzenia (nigdy cicho)
  if (older.length) {
    const single = singlePaper([rows, ...sources.map(x => x.rows), ...older])
    for (const [row, d] of derived) {
      if (d.check) continue
      const mine = rows.filter(r => r[0] === row[0])
      const against = older.some(list => {
        const theirs = list.filter(r => r[0] === row[0])
        if (!theirs.length) return false
        const q = pair(mine, theirs, single(row[0])).get(row)
        return !q || (q[2] !== null && q[2] !== d.cost)
      })
      if (against) derived.set(row, { ...d, check: true })
    }
  }
  const isin = isinFor(rows, sources, isins)
  const clash = clashes(snap.asOf, rows, sources)
  // kwoty ze starszych danych: jeden do jednego, tylko jednoznacznie
  const old = new Map<number, KeptCost>(), free = new Set(kept)
  const need = positions.map((p, i) => ({ p, i })).filter(x => x.p.cost === null)
  const fits = (k: KeptCost, p: SnapshotPos) => k[0] === p.symbol && sameQty(k[1], p.quantity) && (!k[3] || !ownIsin(p) || k[3] === ownIsin(p))
  for (const { p, i } of need) {
    const exact = [...free].filter(k => fits(k, p) && !!k[3] && k[3] === ownIsin(p))
    if (exact.length && exact.every(k => k[2] === exact[0]![2]) && need.filter(x => exact.some(k => fits(k, x.p) && k[3] === ownIsin(x.p))).length <= exact.length) { old.set(i, exact[0]!); free.delete(exact[0]!) }
  }
  for (const { p, i } of need) {
    if (old.has(i)) continue
    const mine = [...free].filter(k => fits(k, p))
    if (mine.length === 1 && need.filter(x => !old.has(x.i) && fits(mine[0]!, x.p)).length === 1) { old.set(i, mine[0]!); free.delete(mine[0]!) }
  }
  return { ...snap, positions: positions.map((p, i) => {
    let next = p
    if (!next.isin) { const found = isin(p.symbol); if (found) next = { ...next, isin: found, isinCarried: true } }
    if (p.cost !== null) return clash.has(rows[i]!) ? { ...next, costUncertain: true } : next
    const d = derived.get(rows[i]!), k = old.get(i)
    if (k && !(d && !d.check && d.cost === k[2])) return { ...next, cost: k[2], costCarried: true, costUncertain: true }
    if (!d) return next
    return { ...next, cost: d.cost, costCarried: true, ...(d.check ? { costUncertain: true } : d.isin ? { costIsin: d.isin } : {}) }
  }) }
}

/** Pola pozycji dziennika, z których składa się raport. */
export interface ReportEntry { print: string; id: string; undone?: string; report?: [account: string, asOf: string]; costs?: [string, number, number, string?][]; bare?: [string, number, string][] }
/** Raporty rachunku z obowiązujących importów, które zapisały pełne wiersze. */
export const sourcesOf = (entries: ReportEntry[], account: string): ReportSource[] => entries
  .filter(e => !e.undone && e.report?.[0] === account && e.bare !== undefined)
  .map(e => ({ id: e.print || e.id, asOf: e.report![1], rows: [...(e.costs ?? []).map(c => [c[0], c[1], c[2], up(c[3])] as ReportRow), ...e.bare!.map(b => [b[0], b[1], null, up(b[2])] as ReportRow)] }))

/** Wiersze, które podają obowiązujące starsze wpisy dziennika (bez chwili raportu albo bez listy wierszy bez kosztu). */
export const olderOf = (entries: (ReportEntry & { accounts?: string[] })[], account: string): ReportRow[][] => entries
  .filter(e => !e.undone && !(e.report && e.bare !== undefined) && (e.report ? e.report[0] === account : !!e.accounts?.includes(account)))
  .map(e => [...(e.costs ?? []).map(c => [c[0], c[1], c[2], up(c[3])] as ReportRow), ...(e.bare ?? []).map(b => [b[0], b[1], null, up(b[2])] as ReportRow)])
  .filter(rows => rows.length > 0)

const key = (rows: ReportRow[]) => JSON.stringify([...rows].map(r => [r[0], r[1], r[2], r[3]]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))

/** Zestaw źródeł uzupełniony o raporty, których dziennik nie zna (starsze dane): taki raport sam jest źródłem. */
function withBase(asOf: string, sources: ReportSource[], base: Snapshot[]): { all: ReportSource[]; extra: SnapshotPos[] } {
  const all = [...sources], extra: SnapshotPos[] = []
  for (const s of base) {
    const rows = rowsOf(s.positions)
    if (s.asOf > asOf || all.some(x => x.asOf === s.asOf && key(x.rows) === key(rows))) continue
    all.push({ id: `?${s.asOf}`, asOf: s.asOf, rows }); extra.push(...s.positions.filter(p => p.isin))
  }
  return { all, extra }
}

/**
 * Kwoty przejęte, których dotychczasowy zestaw raportów nie tłumaczy: pochodzą ze starszych danych (wpisy dziennika bez pełnych
 * wierszy) albo ze źródła, którego w dzienniku już nie ma. Takich kwot nie liczymy od nowa.
 */
function unexplained(state: Snapshot, before: ReportSource[]): KeptCost[] {
  const { all } = withBase(state.asOf, before, [state])
  const told = withCosts(state, all).positions
  return state.positions.flatMap((p, i): KeptCost[] => (p.costCarried && p.cost !== null && told[i]!.cost !== p.cost ? [[p.symbol, p.quantity, p.cost, ownIsin(p) || up(p.costIsin)]] : []))
}

/**
 * Raport rachunku po zmianie zestawu. `snap` – raport, który obowiązuje; `sources` – raporty z dziennika po zmianie; `before` –
 * przed zmianą; `base` – raporty, które obowiązują lub obowiązywały, a dziennik może ich nie znać; `keep` – dotychczasowy stan,
 * z którego zostają kwoty niewytłumaczone zestawem; `older` – wiersze starszych wpisów dziennika (`olderOf`); `drop` – kwoty, które znikają razem z cofanym plikiem (`same` – ile jest takich samych kwot tego papieru, `alike` – ile bez względu na numer ISIN).
 */
export function settle(snap: Snapshot, sources: ReportSource[], o: { before: ReportSource[]; base: Snapshot[]; keep?: Snapshot; older?: ReportRow[][]; drop?: (k: KeptCost, same: number, alike: number) => boolean }): Snapshot {
  const { all, extra } = withBase(snap.asOf, sources, o.base)
  const found = o.keep ? unexplained(o.keep, o.before) : []
  const alike = (a: KeptCost, isin: boolean) => found.filter(b => a[0] === b[0] && sameQty(a[1], b[1]) && a[2] === b[2] && (!isin || a[3] === b[3])).length
  return withCosts(snap, all, found.filter(k => !o.drop?.(k, alike(k, true), alike(k, false))), extra, o.older)
}
