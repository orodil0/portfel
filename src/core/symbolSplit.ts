/**
 * #68 wariant B: rozdział dwóch walorów zapisanych pod jednym symbolem – jako DECYZJA nakładana przy odczycie.
 *
 * W bazie nic się nie zmienia: operacje i raporty zostają pod symbolem z pliku. Decyzja mówi, które z nich należą do drugiego
 * (kolejnego) waloru; przy przeliczaniu dostają one jego lokalny identyfikator zamiast symbolu, więc mają własne partie,
 * własną cenę i własną historię. Usunięcie decyzji przywraca wcześniejszy wynik. Czysta logika, bez bazy.
 *
 * Przypisanie, w tej kolejności: (1) ręczne przypisanie operacji, (2) ISIN operacji albo pozycji raportu, (3) reguła rachunku
 * dla danych bez ISIN. Dane, których żadna reguła nie obejmuje, zostają przy symbolu – aplikacja niczego nie zgaduje.
 */
import { openingId } from './opening'
import type { CostBasis } from './reports'
import { reportCut } from './bookDay'
import { qtyAfter, txOrder } from './lots'
import { PART_MARK } from './paperId'
import { bondInfo } from './bonds'
import type { Instruments } from './instruments'
import type { Snapshot, Tx } from './types'

export const SPLITS_KEY = 'symbolSplits'
/** Znak między symbolem a wyróżnikiem w identyfikatorze wydzielonego waloru (np. `ABC~DE0000000002`). */
export { PART_MARK }

/** Wydzielony walor. Walor, który zostaje przy symbolu, nie ma wpisu. */
export interface SplitPart {
  /** Lokalny identyfikator używany w obliczeniach zamiast symbolu. */
  id: string
  name: string
  /** ISIN-y tego waloru: operacje i pozycje raportów z takim ISIN należą do niego. */
  isins: string[]
  /**
   * Symbol, pod którym ten walor jest notowany (plik notowań). Bez niego walor nie ma notowań z sieci – cenę wpisuje użytkownik.
   * Notowań symbolu z pliku nie dziedziczy: należą do waloru, który przy symbolu został.
   */
  quote?: string
  /**
   * Identyfikator był wolny, gdy walor zapisano (#295): wszystko, co potem dodano w aplikacji pod nim, należy do tego waloru.
   * Rozdziały zapisane wcześniej nie mają znacznika i przy cofnięciu pytają o takie wpisy.
   */
  free?: true
}
export interface SymbolSplit {
  symbol: string
  parts: SplitPart[]
  /** Rachunek → identyfikator waloru dla danych BEZ ISIN na tym rachunku ('' = walor przy symbolu). */
  accounts: Record<string, string>
  /** Klucz operacji (`opKey`) → identyfikator waloru ('' = walor przy symbolu). Ma pierwszeństwo przed ISIN i regułą rachunku. */
  ops: Record<string, string>
  /** Kiedy zapisano decyzję. */
  at: string
  /**
   * Wspólny wpis bilansu otwarcia sprzed rozdziału (klucz: stały identyfikator wpisu), dla rachunków z kilkoma walorami.
   * Rozdział nadaje temu wpisowi koszt samego waloru przy symbolu; „Cofnij rozdział” przywraca treść stąd. Wypełnia aplikacja.
   */
  openings?: Record<string, OpeningStash>
  /** Ręczny koszt i data wpisane dla całej pozycji rachunku, zanim dzielił się na walory (#301). Cofnięcie je przywraca. */
  grouped?: Record<string, Grouped>
  /** Koszty przy wspólnym symbolu dotyczą tylko waloru przy symbolu: rozdział zapisany po #301 albo potwierdzony. */
  costsOk?: true
}
export interface Grouped { cost?: number; date?: string; /** Skład pozycji, przy którym wpisano `cost` (#301). */ of?: CostBasis }
/** Symbol → decyzja. */
export type SymbolSplits = Record<string, SymbolSplit>

const norm = (s: string | undefined) => (s ?? '').trim().toUpperCase()
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** Klucz operacji w decyzji: identyfikator importu, a dla wpisów bez niego numer wiersza. */
export const opKey = (t: Pick<Tx, 'extId' | 'id'>) => t.extId ?? (t.id === undefined ? '' : `#${t.id}`)
/** Wpisy dodane w aplikacji; pozostałe pochodzą z plików i zachowują swój symbol. */
export const addedInApp = (t: Pick<Tx, 'source'>) => t.source === 'manual' || t.source === 'opening'
/** Symbole, które podają dane z plików: operacje i pozycje raportów (także poprzednich). Stany rachunków ręcznych (`manual`) pomijamy. */
export function fileSymbols(tx: Tx[], snapshots: Snapshot[], manual: Set<string>): Set<string> {
  const out = new Set<string>()
  for (const t of tx) if (t.symbol && !addedInApp(t)) out.add(t.symbol)
  for (const top of snapshots) if (!manual.has(top.account)) for (let s: Snapshot | undefined = top; s; s = s.previous) for (const p of s.positions) out.add(p.symbol)
  return out
}
/** Identyfikatory wydzielonych walorów, które w danych z plików oznaczają zarazem niezależny papier o tym samym symbolu. */
export function collisions(tx: Tx[], snapshots: Snapshot[], manual: Set<string>, splits: SymbolSplits): { symbol: string; id: string; name: string }[] {
  const parts = Object.values(splits).flatMap(s => s.parts.map(p => ({ symbol: s.symbol, id: p.id, name: p.name })))
  if (!parts.length) return []
  const used = fileSymbols(tx, snapshots, manual)
  return parts.filter(p => used.has(p.id))
}
/** Wpis dodany w aplikacji pod identyfikatorem waloru sprzed znacznika `free`: nie wiadomo, czy to ten walor, czy osobny papier. */
export interface Uncertain { key: string; symbol: string; id: string; account: string; tx?: Tx; position?: Snapshot['positions'][number] }
export function uncertainEntries(tx: Tx[], snapshots: Snapshot[], manual: Set<string>, splits: SymbolSplits): Uncertain[] {
  const ids = new Map(Object.values(splits).flatMap(s => s.parts.filter(p => !p.free).map(p => [p.id, s.symbol] as const)))
  if (!ids.size) return []
  const out = new Map<string, Uncertain>()
  const stateKey = (account: string, id: string) => `stan:${account}§${id}`
  for (const top of snapshots) if (manual.has(top.account)) for (let s: Snapshot | undefined = top; s; s = s.previous) for (const p of s.positions) {
    const symbol = ids.get(p.symbol), key = stateKey(top.account, p.symbol)
    if (symbol && !out.has(key)) out.set(key, { key, symbol, id: p.symbol, account: top.account, position: p })
  }
  for (const t of tx) {
    const symbol = t.symbol ? ids.get(t.symbol) : undefined
    // bilans otwarcia ze stanu rachunku ręcznego idzie za tym stanem
    if (!symbol || !addedInApp(t) || (t.source === 'opening' && out.has(stateKey(t.account, t.symbol!)))) continue
    out.set(`tx:${opKey(t)}`, { key: `tx:${opKey(t)}`, symbol, id: t.symbol!, account: t.account, tx: t })
  }
  return [...out.values()].sort((a, b) => a.key.localeCompare(b.key))
}
/** Klucz odpowiedzi, która dotyczy wpisu albo pozycji stanu rachunku ręcznego. */
export const entryKey = (t: Tx, own: Set<string>) => own.has(`tx:${opKey(t)}`) || (t.source === 'opening' && own.has(`stan:${t.account}§${t.symbol}`))
export const uncertainText = (u: { symbol: string; id: string }) => `Rozdział ${u.symbol} pochodzi ze starszej wersji, a pod oznaczeniem ${u.id} są wpisy dodane w aplikacji. Nie wiadomo, czy to wydzielony walor, czy osobny papier – „Cofnij rozdział” zapyta o każdy z nich.`
export const collisionText = (c: { symbol: string; id: string; name: string }) => `Symbol ${c.id} z Twoich plików jest taki sam jak wewnętrzne oznaczenie waloru „${c.name}” z rozdziału ${c.symbol}. Dopóki rozdział trwa, oba są liczone razem. „Cofnij rozdział” zostawia operacje z plików pod ich symbolem.`
/** Identyfikator wydzielonego waloru: symbol i wyróżnik (zwykle ISIN). */
export const partId = (symbol: string, mark: string) => `${symbol}${PART_MARK}${mark}`
/** Symbol, pod którym walor jest zapisany w bazie (dla identyfikatora wydzielonego waloru – symbol z pliku). */
export function storedSymbol(symbol: string, splits: SymbolSplits): string {
  for (const s of Object.values(splits)) if (s.parts.some(p => p.id === symbol)) return s.symbol
  return symbol
}
export const partOf = (symbol: string, splits: SymbolSplits): { split: SymbolSplit; part: SplitPart } | undefined => {
  for (const split of Object.values(splits)) { const part = split.parts.find(p => p.id === symbol); if (part) return { split, part } }
  return undefined
}

export function validBasis(v: unknown): v is CostBasis {
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
  return !!v && typeof v === 'object' && num((v as CostBasis).quantity) && ((v as CostBasis).checked === undefined || typeof (v as CostBasis).checked === 'boolean') && ((v as CostBasis).over === undefined || typeof (v as CostBasis).over === 'boolean') && !!(v as CostBasis).isins && typeof (v as CostBasis).isins === 'object' && Object.values((v as CostBasis).isins).every(num)
}
export function validSplits(v: unknown): v is SymbolSplits {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const str = (x: unknown): x is string => typeof x === 'string'
  const ids = new Set<string>()
  for (const [symbol, s] of Object.entries(v as Record<string, SymbolSplit>)) {
    if (!s || typeof s !== 'object' || s.symbol !== symbol || !symbol.trim() || symbol.includes(PART_MARK) || !str(s.at) || !Array.isArray(s.parts) || !s.parts.length) return false
    const mine = new Set<string>(), isins = new Set<string>()
    for (const p of s.parts) {
      if (!p || typeof p !== 'object' || !str(p.id) || !str(p.name) || !Array.isArray(p.isins) || !p.isins.every(str)) return false
      if (p.quote !== undefined && (!str(p.quote) || !p.quote.trim() || p.quote.includes(PART_MARK))) return false
      if (p.free !== undefined && p.free !== true) return false
      // identyfikator zaczyna się od symbolu i znaku rozdziału – nie pomyli się z symbolem z pliku ani z innym rozdziałem
      if (!p.id.startsWith(symbol + PART_MARK) || p.id.length <= symbol.length + 1 || p.id.slice(symbol.length + 1).includes(PART_MARK) || ids.has(p.id)) return false
      for (const i of p.isins) { if (norm(i) !== i || !i || isins.has(i)) return false; isins.add(i) }
      ids.add(p.id); mine.add(p.id)
    }
    for (const m of [s.accounts, s.ops]) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) return false
      if (!Object.entries(m).every(([k, to]) => !!k && str(to) && (to === '' || mine.has(to)))) return false
    }
    if (s.costsOk !== undefined && s.costsOk !== true) return false
    if (s.grouped !== undefined && (!s.grouped || typeof s.grouped !== 'object' || Array.isArray(s.grouped) || !Object.values(s.grouped).every(g => !!g && typeof g === 'object'
      && (g.cost === undefined || (typeof g.cost === 'number' && Number.isFinite(g.cost) && g.cost >= 0)) && (g.date === undefined || str(g.date)) && (g.of === undefined || validBasis(g.of))))) return false
    if (s.openings !== undefined && (!s.openings || typeof s.openings !== 'object' || Array.isArray(s.openings) || !Object.values(s.openings).every(x => !!x && typeof x === 'object' && typeof x.price === 'number' && Number.isFinite(x.price) && x.price >= 0 && str(x.date) && str(x.currency)
      && (x.note === undefined || str(x.note)) && (x.hand === undefined || x.hand === true)))) return false
  }
  // identyfikator wydzielonego waloru nie może być zarazem rozdzielanym symbolem
  return ![...ids].some(id => Object.prototype.hasOwnProperty.call(v, id))
}

/**
 * Do którego waloru należą dane: identyfikator wydzielonego waloru, '' = walor przy symbolu, null = żadna reguła ich nie obejmuje
 * (zostają przy symbolu i czekają na przypisanie).
 */
export function assign(s: SymbolSplit, d: { account: string; isin?: string; key?: string }): string | null {
  const byOp = d.key ? own(s.ops, d.key) : undefined
  if (byOp !== undefined) return byOp
  const isin = norm(d.isin)
  if (isin) return s.parts.find(p => p.isins.includes(isin))?.id ?? ''
  const byAccount = own(s.accounts, d.account)
  return byAccount === undefined ? null : byAccount
}

/** Bilans otwarcia wydzielonego waloru jest zapisany pod symbolem z pliku; rozpoznaje go stały identyfikator wpisu. */
const openingPart = (s: SymbolSplit, t: Tx) => (t.source === 'opening' && t.extId ? s.parts.find(p => t.extId === openingId(t.account, p.id))?.id : undefined)

const txPart = (s: SymbolSplit, t: Tx) => openingPart(s, t) ?? assign(s, { account: t.account, isin: t.isin, key: opKey(t) })

/** Operacje w zapisie obliczeń: wpisy wydzielonych walorów dostają ich identyfikator zamiast symbolu. Reszta bez zmian (te same obiekty). */
export function paperTx(tx: Tx[], splits: SymbolSplits): Tx[] {
  if (!Object.keys(splits).length) return tx
  return tx.map(t => {
    const s = t.symbol ? own(splits, t.symbol) : undefined
    if (!s) return t
    const to = txPart(s, t)
    if (!to) return t
    const part = s.parts.find(p => p.id === to)!
    return { ...t, symbol: to, name: !t.name || t.name === s.symbol ? part.name : t.name }
  })
}

const splitPositions = (snap: Snapshot, splits: SymbolSplits): Snapshot => {
  let changed = false
  const positions = snap.positions.map(p => {
    const s = own(splits, p.symbol)
    const to = s ? assign(s, { account: snap.account, isin: p.isin }) : null
    if (!s || !to) return p
    changed = true
    const part = s.parts.find(x => x.id === to)!
    return { ...p, symbol: to, name: !p.name || p.name === s.symbol ? part.name : p.name }
  })
  const previous = snap.previous ? splitPositions(snap.previous, splits) : undefined
  return changed || previous !== snap.previous ? { ...snap, positions, ...(previous ? { previous } : {}) } : snap
}
/** Raporty w zapisie obliczeń: pozycje wydzielonych walorów pod ich identyfikatorem. */
export function paperSnapshots(snapshots: Snapshot[], splits: SymbolSplits): Snapshot[] {
  return Object.keys(splits).length ? snapshots.map(s => splitPositions(s, splits)) : snapshots
}

/** Spis walorów w zapisie obliczeń: ISIN wydzielonego waloru jest faktem o nim, nie o symbolu z pliku. */
export function splitFacts(reg: Instruments, splits: SymbolSplits): Instruments {
  if (!Object.keys(splits).length) return reg
  const out: Instruments = { ...reg }
  for (const s of Object.values(splits)) {
    const facts = own(reg, s.symbol)
    if (!facts) continue
    const moved = new Map<string, typeof facts>()
    const stay = facts.filter(f => {
      const part = f.field === 'isin' ? s.parts.find(p => p.isins.includes(f.value)) : undefined
      if (!part) return true
      moved.set(part.id, [...(moved.get(part.id) ?? []), f])
      return false
    })
    if (stay.length) out[s.symbol] = stay; else delete out[s.symbol]
    for (const [id, list] of moved) out[id] = [...(own(out, id) ?? []), ...list]
  }
  return out
}

export interface Unassigned { symbol: string; account: string
  /** Operacje bez ISIN, których nie obejmuje żadna reguła decyzji. */ ops: Tx[]
  /** Pozycje raportu bez ISIN na tym rachunku. */ positions: number }
/**
 * Dane rozdzielonego symbolu, które czekają na przypisanie (np. nowa operacja bez ISIN zaimportowana po rozdziale). Zostają przy
 * symbolu z pliku, a wynik tego rachunku dla symbolu jest do tego czasu niepewny. `tx`, `snapshots` – dane z bazy, przed rozdziałem.
 */
export function unassigned(tx: Tx[], snapshots: Snapshot[], splits: SymbolSplits): Unassigned[] {
  const out = new Map<string, Unassigned>()
  const at = (symbol: string, account: string) => { const k = `${symbol}\n${account}`; let e = out.get(k); if (!e) out.set(k, e = { symbol, account, ops: [], positions: 0 }); return e }
  for (const t of tx) { const s = t.symbol ? own(splits, t.symbol) : undefined; if (s && t.source !== 'opening' && txPart(s, t) === null) at(s.symbol, t.account).ops.push(t) }
  for (const snap of snapshots) for (const p of snap.positions) { const s = own(splits, p.symbol); if (s && assign(s, { account: snap.account, isin: p.isin }) === null) at(s.symbol, snap.account).positions++ }
  return [...out.values()].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.account.localeCompare(b.account))
}

/**
 * Wpisy bilansu otwarcia do zapisu w bazie: pod symbolem z pliku (identyfikator waloru zostaje w stałym `extId` wpisu, po którym
 * odczyt przypisuje go z powrotem). Dzięki temu po usunięciu decyzji w bazie nie zostaje żaden symbol, którego nie było w plikach.
 */
export function storedOpening<T extends { add: Tx[]; update: { id: number; changes: Partial<Tx> }[] }>(c: T, splits: SymbolSplits): T {
  if (!Object.keys(splits).length) return c
  const back = <X extends Partial<Tx>>(t: X): X => (t.symbol && partOf(t.symbol, splits) ? { ...t, symbol: storedSymbol(t.symbol, splits) } : t)
  return { ...c, add: c.add.map(back), update: c.update.map(u => ({ ...u, changes: back(u.changes) })) }
}

/** Koszt jednostkowy, jaki bilans otwarcia przyjmuje z raportu dla waloru (koszt z raportu albo wycena, na sztukę); null – brak pozycji. */
const reportUnit = (snap: Snapshot, symbol: string): number | null => {
  let q = 0, v = 0, cost: number | null = 0
  for (const p of snap.positions) if (p.symbol === symbol) { q += p.quantity; v += p.value; cost = cost === null || p.cost === null ? null : cost + p.cost }
  return q > 1e-9 ? (cost ?? v) / q : null
}
/** Wspólny wpis bilansu otwarcia sprzed rozdziału – to, co mógł ustawić użytkownik albo raport. */
export interface OpeningStash { price: number; date: string; currency: string; note?: string; priced?: Tx['priced']; /** Wpis był już zmieniony ręcznie. */ hand?: true }
const STASHED = ['price', 'date', 'currency', 'note'] as const

/**
 * Bilans otwarcia a zmiana decyzji. Wpis bilansu (jeden na rachunek i walor) leży w bazie pod symbolem z pliku; do którego
 * waloru należy, mówi jego stały identyfikator. Zasada: wpisu nie tworzymy od nowa, jeśli da się go przepiąć – cena, data
 * i ręczne poprawki użytkownika zostają.
 *
 * Rozdział (dla wspólnego wpisu rachunku):
 * - rachunek tylko z walorem przy symbolu – nic się nie zmienia;
 * - rachunek tylko z jednym wydzielonym walorem – wpis przechodzi do niego (zmiana samego identyfikatora);
 * - rachunek z kilkoma walorami albo bez raportu – wpis zostaje bilansem waloru przy symbolu, a jego treść sprzed rozdziału jest zapamiętana
 *   w decyzji. Nietknięty przez użytkownika dostaje koszt tego waloru z bieżącego raportu rachunku; zmieniony ręcznie albo bez
 *   raportu zostaje, jak był (`kept` – do sprawdzenia przez użytkownika).
 * Walor, który przestaje istnieć (cofnięcie): jego wpis wraca do wspólnego – sam zmienia identyfikator, a gdy wpisów jest
 * kilka, łączą się w jeden: z treścią zapamiętaną przy rozdziale (o ile użytkownik nie zmienił wpisu później), inaczej ze
 * średnią ważoną kosztu i najwcześniejszą datą. Działa bez raportu. `tx`, `snapshots` – dane z bazy.
 */
export function openingPlan(tx: Tx[], snapshots: Snapshot[], before: SymbolSplits, after: SymbolSplits, symbol: string, edited: (t: Tx) => boolean):
  { update: { id: number; changes: Partial<Tx> }[]; remove: number[]; add: Tx[]; openings: Record<string, OpeningStash>; kept: number } {
  const was = own(before, symbol), now = own(after, symbol)
  const openings: Record<string, OpeningStash> = { ...(was?.openings ?? {}) }, update = new Map<number, Partial<Tx>>(), remove: number[] = [], add: Tx[] = []
  let kept = 0
  const set = (t: Tx, ch: Partial<Tx>) => update.set(t.id!, { ...update.get(t.id!), ...ch })
  const mine = tx.filter(t => t.source === 'opening' && t.type === 'BUY' && t.symbol === symbol && t.id !== undefined && !!t.extId)
  const family = [symbol, ...(was?.parts ?? []).map(p => p.id), ...(now?.parts ?? []).map(p => p.id)]
  for (const account of new Set(mine.map(t => t.account))) {
    const joint = openingId(account, symbol)
    const rows = mine.filter(t => t.account === account && family.some(id => t.extId === openingId(account, id)))
    let main = rows.find(t => t.extId === joint)
    const snap = snapshots.find(s => s.account === account), others = tx.filter(t => t.account === account && t.source !== 'opening' && t.symbol === symbol)
    /** Walory, które rachunek ma według decyzji: z raportu i z operacji, bez samego bilansu. */
    const papersOf = (splits: SymbolSplits) => [...new Set([...(snap ? paperSnapshots([snap], splits)[0]!.positions.map(p => p.symbol) : []), ...paperTx(others, splits).map(t => t.symbol!)].filter(id => family.includes(id)))].sort()
    const papers = papersOf(after)
    // poprawka decyzji, która na tym rachunku niczego nie przesuwa między walorami, zostawia jego wpisy w spokoju
    if (was && now && papersOf(before).join('\n') === papers.join('\n')) continue
    // 1. dotychczasowe wpisy walorów wracają do wspólnego, a wspólny odzyskuje treść sprzed rozdziału
    const parts = rows.filter(t => t !== main), stash = own(openings, joint)
    if (parts.length || (main && stash)) {
      const all = main ? [main, ...parts] : parts, target = all[0]!
      // użytkownik zmienił wpis już po rozdziale – jego zmiana ma pierwszeństwo przed treścią zapamiętaną
      const restore = !!stash && !(main && main.handEdited && !stash.hand) && !parts.some(t => t.handEdited)
      if (all.length > 1) {
        const q = all.reduce((a, t) => a + t.quantity, 0), sameCurrency = all.every(t => t.currency === target.currency)
        set(target, { quantity: q, ...(restore ? {} : { priced: undefined, ...(sameCurrency && q > 0 ? { price: all.reduce((a, t) => a + t.quantity * t.price, 0) / q } : {}), date: all.map(t => t.date).sort()[0]!,
          ...(all.some(t => t.handEdited) ? { handEdited: true as const } : {}) }) })
        for (const t of all.slice(1)) remove.push(t.id!)
      }
      if (restore) set(target, { ...Object.fromEntries(STASHED.filter(k => stash![k] !== undefined && stash![k] !== target[k]).map(k => [k, stash![k]])), ...(stash!.priced || target.priced ? { priced: stash!.priced } : {}), ...(stash!.hand && !target.handEdited ? { handEdited: true as const } : {}) })
      if (target.extId !== joint) set(target, { extId: joint })
      main = { ...target, ...update.get(target.id!) }
    }
    if (!now) { delete openings[joint]; continue }
    if (!main) continue
    // 2. wspólny wpis a walory, które rachunek ma po rozdziale
    const split = papers.filter(id => id !== symbol)
    // bez raportu rachunku nie wiadomo, czyje sztuki niesie wpis – zostaje, jak był, do sprawdzenia
    if (snap && !split.length) continue
    if (snap && papers.length === 1) { set(main, { extId: openingId(account, split[0]!) }); continue }
    // treść sprzed rozdziału zapamiętujemy raz – kolejne poprawki decyzji jej nie nadpisują
    if (!stash) openings[joint] = { price: main.price, date: main.date, currency: main.currency, ...(main.note !== undefined ? { note: main.note } : {}), ...(main.priced ? { priced: main.priced } : {}), ...(main.handEdited ? { hand: true as const } : {}) }
    const mapped = snap ? paperSnapshots([snap], after)[0]! : undefined
    const unit = mapped && papers.includes(symbol) && !bondInfo(symbol) ? reportUnit(mapped, symbol) : null
    const repriced = !edited(main) && unit !== null
    if (!repriced) kept++
    // cena z bieżącego raportu; przeliczenie na jednostki sprzed podziału akcji robi uzgodnienie bilansu (z `priced`)
    else if (Math.abs(unit - main.price) > 1e-12 || main.priced?.unit !== unit || main.priced.asOf !== snap!.asOf) set(main, { price: unit, priced: { unit, asOf: snap!.asOf } })
    // Wydzielony walor, którego raport już nie pokazuje (sprzedany), a którego sprzedaże nie mają pokrycia w zakupach: jego sztuki
    // były we wspólnym wpisie. Dostaje z niego własny wpis – z tą samą datą – inaczej rozdział zostawiłby sprzedaż bez kosztu.
    // Koszt: to, co zostaje z kosztu wspólnego wpisu po wycenie waloru przy symbolu; gdy tego nie da się policzyć – cena wspólna.
    const shown = new Set(mapped?.positions.map(p => p.symbol) ?? [])
    const ops = paperTx(others, after).slice().sort(txOrder)
    // największy niedobór w czasie, w jednostkach z dnia wspólnego wpisu: podział akcji po tym dniu mnoży sztuki z bilansu,
    // więc niedobór po podziale 1:2 pokrywa połowa tylu sztuk sprzed podziału
    const from = main.date
    const short = (id: string) => { let run = 0, factor = 1, worst = 0
      for (const t of ops) if (t.symbol === id) { if (t.type === 'SPLIT' && t.quantity > 0 && t.date > from) factor *= t.quantity; run = qtyAfter(run, t); worst = Math.max(worst, -run / factor) }
      return worst }
    const carve = split.filter(id => !shown.has(id)).map(id => [id, Math.min(short(id), main!.quantity)] as const).filter(([, q]) => q > 1e-9)
    const total = carve.reduce((a, [, q]) => a + q, 0)
    if (!total || total > main.quantity + 1e-9) continue
    let mainNeed = 0, mainFactor = 1, run = 0
    for (const t of ops) if (t.symbol === symbol && (!snap || t.date <= reportCut(snap))) { if (t.type === 'SPLIT' && t.quantity > 0 && t.date > from) mainFactor *= t.quantity; run = qtyAfter(run, t) }
    // `unit` to cena sztuki z raportu, a wpis ma sztuki sprzed podziałów akcji waloru przy symbolu
    const left = main.quantity - total, rest = main.quantity * main.price - left * (repriced ? unit! * mainFactor : main.price)
    // reszta kosztu jest wiarygodna tylko wtedy, gdy wspólny wpis ma dokładnie tyle sztuk, ile potrzebują oba walory; wpis
    // zniekształcony wcześniej (np. podział akcji jednego waloru objął przed rozdziałem oba) nie daje podstawy do wyliczenia
    if (mapped) mainNeed = Math.max(0, (mapped.positions.filter(p => p.symbol === symbol).reduce((q, p) => q + p.quantity, 0) - run) / mainFactor)
    const exact = repriced && carve.length === 1 && rest >= 0 && Math.abs(mainNeed - left) < 1e-6
    if (!exact && repriced) kept++
    for (const [id, q] of carve) add.push({ account, date: main.date, type: 'BUY', symbol, ...(main.name !== undefined ? { name: main.name } : {}), quantity: q, price: exact ? rest / total : main.price, currency: main.currency, fee: 0, amount: 0,
      source: 'opening', extId: openingId(account, id), ...(main.note !== undefined ? { note: main.note } : {}), ...(main.handEdited ? { handEdited: true as const } : {}) })
    // z raportem liczbę sztuk wpisu waloru przy symbolu uzgodni bilans otwarcia; bez raportu odejmujemy wydzielone sztuki tutaj
    if (!snap) set(main, { quantity: left })
  }
  // decyzja nie trzyma zapamiętanych wpisów rachunków, na których wspólnego wpisu już nie ma i nie będzie
  return { update: [...update].filter(([id]) => !remove.includes(id)).map(([id, changes]) => ({ id, changes })), remove, add, openings, kept }
}

/** Identyfikator wydzielonego waloru → symbol jego notowań (tylko walory, które go mają). */
export const quoteSymbols = (splits: SymbolSplits): Map<string, string> =>
  new Map(Object.values(splits).flatMap(s => s.parts.filter(p => p.quote?.trim()).map(p => [p.id, p.quote!.trim()] as const)))
/** Identyfikator wydzielonego waloru → nazwa do wyświetlania. */
export const paperNames = (splits: SymbolSplits): [string, string][] => Object.values(splits).flatMap(s => s.parts.map(p => [p.id, p.name] as [string, string]))

/** Cena jednostki każdego waloru w raporcie (wartość / liczba sztuk); pozycja bez wyceny nie daje ceny – jak przy zapisie raportu. */
function reportPrices(s: Snapshot): Map<string, { price: number; currency: string }> {
  const agg = new Map<string, { v: number; q: number; c: string; unknown?: boolean }>()
  for (const p of s.positions) { const a = agg.get(p.symbol) ?? { v: 0, q: 0, c: p.valueCurrency }; a.v += p.value; a.q += p.quantity; if (p.noPrice) a.unknown = true; agg.set(p.symbol, a) }
  return new Map([...agg].filter(([, a]) => a.q && !a.unknown).map(([symbol, a]) => [symbol, { price: a.v / a.q, currency: a.c }]))
}
/**
 * Ceny w zapisie obliczeń. Tabela cen ma klucz „symbol z pliku”, a import raportu zapisuje pod nim cenę wszystkiego, co raport
 * pod tym symbolem pokazuje. Po rozdziale:
 * - wydzielony walor dostaje cenę z najnowszego raportu, który go zawiera – chyba że ma nowszą własną (wpisaną albo z notowań);
 * - cena symbolu, która pochodzi z raportu (ten sam dzień i dom maklerski), jest liczona tylko z pozycji waloru przy symbolu;
 *   gdy raport go nie zawiera, to nie jest jego cena – zostaje cena z jego ostatniego raportu albo brak ceny.
 * Tabela w bazie się nie zmienia, więc cofnięcie rozdziału niczego nie musi odtwarzać. `snapshots` – raporty z bazy.
 */
export function paperPrices<P extends { symbol: string; price: number; currency: string; asOf: string; source: string }>(prices: P[], snapshots: Snapshot[], splits: SymbolSplits): P[] {
  if (!Object.keys(splits).length) return prices
  const out = new Map(prices.map(p => [p.symbol, p]))
  for (const split of Object.values(splits)) {
    const row = out.get(split.symbol), latest = new Map<string, P>()
    let origin: Map<string, { price: number; currency: string }> | undefined
    for (const s of snapshots) {
      if (!s.positions.some(p => p.symbol === split.symbol)) continue
      const per = reportPrices(paperSnapshots([s], { [split.symbol]: split })[0]!)
      for (const [symbol, p] of per) { const cur = latest.get(symbol); if (!cur || cur.asOf < s.asOf) latest.set(symbol, { symbol, ...p, asOf: s.asOf, source: s.broker } as P) }
      if (row && row.asOf === s.asOf && row.source === s.broker) origin = per
    }
    if (row && origin) {
      const mine = origin.get(split.symbol), older = latest.get(split.symbol)
      if (mine) out.set(split.symbol, { ...row, ...mine }); else if (older) out.set(split.symbol, older); else out.delete(split.symbol)
    }
    for (const part of split.parts) { const r = latest.get(part.id), own = out.get(part.id); if (r && (!own || own.asOf < r.asOf)) out.set(part.id, r) }
  }
  return [...out.values()]
}

/** Walory rodziny symbolu, które rachunek ma według decyzji: z raportu i z operacji (bez bilansu otwarcia). */
export function accountPapers(account: string, symbol: string, splits: SymbolSplits, tx: Tx[], snapshots: Snapshot[]): string[] {
  const ids = [symbol, ...(own(splits, symbol)?.parts ?? []).map(p => p.id)]
  const snap = snapshots.find(s => s.account === account)
  const ops = tx.filter(t => t.account === account && t.source !== 'opening' && !!t.symbol && ids.includes(t.symbol))
  return [...new Set([...(snap ? paperSnapshots([snap], splits)[0]!.positions.map(p => p.symbol) : []), ...paperTx(ops, splits).map(t => t.symbol!)].filter(id => ids.includes(id)))].sort()
}
/**
 * Walory, na które dzieli się pozycja symbolu w bieżącym raporcie rachunku (identyfikatory; bez decyzji – sam symbol). `stored` –
 * czy pozycja zapisana wprost pod oznaczeniem waloru jest tym walorem (stan ręczny); w pliku z raportem to niezależny papier.
 */
export function positionPapers(snap: Snapshot, symbol: string, s: SymbolSplit | undefined, stored: (id: string) => boolean = () => !!snap.manual): Map<string, Snapshot['positions']> {
  const out = new Map<string, Snapshot['positions']>()
  for (const p of snap.positions) {
    const own = s?.parts.some(x => x.id === p.symbol) && stored(p.symbol) ? p.symbol : undefined
    if (p.symbol !== symbol && !own) continue
    const id = own ?? ((s && assign(s, { account: snap.account, isin: p.isin })) || symbol)
    out.set(id, [...(out.get(id) ?? []), p])
  }
  return out
}
/** Rachunki, na których koszt albo data przy wspólnym symbolu mogły dotyczyć obu walorów (rozdział sprzed #301). */
export function costsToCheck(s: SymbolSplit, snapshots: Snapshot[], costs: Record<string, unknown>, dates: Record<string, unknown>): string[] {
  if (s.costsOk) return []
  return snapshots.filter(snap => positionPapers(snap, s.symbol, s).size > 1 && [costs, dates].some(m => own(m, `${snap.account}§${s.symbol}`) !== undefined)).map(snap => snap.account)
}
/**
 * Ustawienia z kluczem „rachunek§symbol” (koszt i data z raportu, cena rachunku) w zapisie obliczeń. Gdy rachunek ma wyłącznie
 * jeden wydzielony walor, to, co użytkownik ustawił tam dla symbolu z pliku, dotyczyło właśnie tego waloru – ustawienie idzie
 * za nim, o ile walor nie ma już własnego. Ustawienia w bazie się nie zmieniają. `tx`, `snapshots` – dane z bazy.
 */
export function paperAccountSettings<T>(map: Record<string, T>, tx: Tx[], snapshots: Snapshot[], splits: SymbolSplits): Record<string, T> {
  if (!Object.keys(splits).length) return map
  let out = map
  for (const key of Object.keys(map)) {
    const i = key.lastIndexOf('§'), account = key.slice(0, i), symbol = key.slice(i + 1)
    if (i < 0 || !own(splits, symbol)) continue
    const papers = accountPapers(account, symbol, splits, tx, snapshots)
    if (papers.length !== 1 || papers[0] === symbol) continue
    const to = `${account}§${papers[0]}`
    if (out === map) out = { ...map }
    if (!Object.prototype.hasOwnProperty.call(map, to)) out[to] = map[key]!
    delete out[key]
  }
  return out
}
