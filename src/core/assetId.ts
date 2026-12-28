import { openingId } from './opening'
import { isPartId, paperLabel } from './paperId'
import type { Snapshot, SnapshotPos, Tx } from './types'

/**
 * #106 B: aktywo wyceniane kwotą (lokata, nieruchomość) ma własny, lokalny identyfikator zamiast symbolu z nazwy.
 * Symbol z nazwy mógł być taki sam jak ticker papieru na innym rachunku – wspólna tabela cen, klasyfikacja i koszt
 * łączyły wtedy dwa różne aktywa. Identyfikator zaczyna się od „@” (żaden ticker tak nie wygląda) i nie zależy od nazwy:
 * zmiana nazwy nie zmienia tożsamości. Ten sam mechanizm może dostać papier bez ISIN przy #68 B.
 */
const AMOUNT = 'Aktywo (kwota)'
export const ASSET_ID_PREFIX = '@'
export const isAssetId = (symbol: string | undefined | null) => typeof symbol === 'string' && symbol.startsWith(ASSET_ID_PREFIX)
export function newAssetId(taken: Set<string> = new Set()): string {
  for (;;) {
    const b = new Uint8Array(6); crypto.getRandomValues(b)
    const id = ASSET_ID_PREFIX + [...b].map(x => (x % 36).toString(36)).join('').toUpperCase()
    if (!taken.has(id)) { taken.add(id); return id }
  }
}

/** Nazwy aktywów z identyfikatorem – do wyświetlania (ustawiane przy budowie modelu). */
const names = new Map<string, string>()
export function setAssetNames(snapshots: Snapshot[]) {
  names.clear()
  for (const top of snapshots) for (const s of [top.previous, top]) for (const p of s?.positions ?? []) if (isAssetId(p.symbol)) names.set(p.symbol, p.name || 'Aktywo wyceniane kwotą')
}
/** To, co widzi użytkownik: ticker papieru albo nazwa aktywa z identyfikatorem. */
export const symLabel = (symbol: string | undefined | null) => (isAssetId(symbol) ? names.get(symbol!) ?? 'Aktywo wyceniane kwotą' : isPartId(symbol) ? paperLabel(symbol) : symbol ?? '')

const SEP = '§'
/** Ustawienia z kluczem „rachunek§symbol” – idą za aktywem. */
export const ACCOUNT_KEYED = ['reportCosts', 'reportDates', 'accountPrices'] as const
/** Ustawienia z kluczem „symbol” wspólnym dla rachunków – kopiujemy, żeby papier o tym samym symbolu zachował swoje. */
export const SYMBOL_KEYED = ['classOverrides', 'okiOverrides'] as const
export type AssetMeta = Partial<Record<(typeof ACCOUNT_KEYED)[number] | (typeof SYMBOL_KEYED)[number] | 'reportCostBasis', Record<string, unknown>>>

/** Operacja pokazywana w podglądzie i w kontroli wykonanych nadań. */
export interface AssetOp { id: number; date: string; type: Tx['type']; isin?: string; source: Tx['source']; quantity: number }
export interface AmountIdItem { account: string; old: string; id: string; name: string; value: number | null; currency: string
  /** Co idzie za aktywem: nazwy ustawień i wpis bilansu otwarcia. */ moves: string[]
  /** Operacje rachunku pod tym samym symbolem, które zostają przy papierze (stary symbol). */ kept: AssetOp[]
  /** Powód pominięcia: pozycji nie da się przenieść bez zgadywania – nadanie jej nie obejmuje. */ skip?: string }
/**
 * Zapis wykonanego nadania – do cofnięcia. `tx`: id operacji przeniesionych razem z aktywem; `keys`: nazwy ustawień przeniesionych
 * (rachunek§symbol) albo skopiowanych (symbol). Brak obu pól = nadanie sprzed poprawki: przenosiło wszystkie operacje symbolu i nie zapisało których.
 */
export interface AssetRename { account: string; from: string; to: string; tx?: number[]; keys?: string[] }
export interface AssetData { snapshots: Snapshot[]; tx: Tx[]; meta: AssetMeta }
export interface AssetChanges { snapshots: Snapshot[]; tx: { id: number; changes: Partial<Tx> }[]; meta: AssetMeta; /** Wykonane zmiany z id przeniesionych operacji – do zapisania na potrzeby cofnięcia. */ done: AssetRename[] }

const MOVE_LABEL: Record<string, string> = { reportCosts: 'koszt zakupu', reportDates: 'data zakupu', accountPrices: 'cena przypisana do rachunku', classOverrides: 'klasyfikacja (kopia)', okiOverrides: 'kwalifikacja OKI (kopia)' }
const amountPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).filter(p => p.symbol === symbol && p.category === AMOUNT)
const unitPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).some(p => p.symbol === symbol && p.category !== AMOUNT)
const op = (t: Tx): AssetOp => ({ id: t.id!, date: t.date, type: t.type, ...(t.isin ? { isin: t.isin } : {}), source: t.source, quantity: t.quantity })

const TRADES = new Set<Tx['type']>(['BUY', 'SELL', 'SPLIT'])
/**
 * Operacje rachunku pod symbolem aktywa kwotowego: co idzie za aktywem, a co zostaje (weryfikacja i 3/4 audytora w #106).
 * Za aktywem idzie wyłącznie jego wpis bilansu otwarcia (źródło „opening”, extId „opening:rachunek:symbol”, bez ISIN).
 * Każda inna operacja – zakup lub sprzedaż papieru, dywidenda, podział, wpis ręczny bez ISIN – zostaje pod dotychczasowym symbolem.
 * Klucz bilansu otwarcia jest wspólny dla aktywa i papieru o tym samym symbolu: gdy rachunek ma pod tym symbolem także papier
 * (w stanie albo w operacjach kupna, sprzedaży, podziału), nie wiadomo, czyje sztuki pokrywa bilans – pozycja jest wtedy pomijana (`skip`).
 */
function splitOps(tx: Tx[], account: string, symbol: string, shared: boolean): { moved: Tx[]; kept: Tx[]; skip?: string } {
  const all = tx.filter(t => t.account === account && t.symbol === symbol && t.id !== undefined)
  const opening = (t: Tx) => t.source === 'opening' && t.extId === openingId(account, symbol) && !t.isin
  const rest = all.filter(t => !opening(t)), mine = all.filter(opening)
  if (mine.length && (shared || rest.some(t => TRADES.has(t.type))))
    return { moved: [], kept: all, skip: 'bilans otwarcia pod tym symbolem może dotyczyć także papieru (ten sam klucz bilansu) – nie da się go przypisać bez zgadywania' }
  return shared ? { moved: [], kept: all } : { moved: mine, kept: rest }
}

/** Aktywa kwotowe ze starym symbolem (z nazwy): jedno na rachunek i symbol, z bieżącego albo poprzedniego stanu. */
export function legacyAmountAssets(data: AssetData, makeId: () => string = () => newAssetId()): AmountIdItem[] {
  const out: AmountIdItem[] = []
  for (const top of data.snapshots) for (const s of [top, top.previous]) for (const p of s?.positions ?? []) {
    if (p.category !== AMOUNT || isAssetId(p.symbol) || out.some(x => x.account === top.account && x.old === p.symbol)) continue
    const key = top.account + SEP + p.symbol
    // rachunek, który pod tym samym symbolem ma też papier w sztukach (w drugim ze stanów), zachowuje ustawienia przy papierze
    const shared = unitPos(top, p.symbol) || unitPos(top.previous, p.symbol)
    const { moved, kept, skip } = splitOps(data.tx, top.account, p.symbol, shared)
    // ustawienia rachunku idą za aktywem tylko wtedy, gdy pod tym symbolem nie zostaje żadna operacja
    const moves = shared || kept.length ? [] : ACCOUNT_KEYED.filter(k => data.meta[k] && key in data.meta[k]!).map(k => MOVE_LABEL[k])
    for (const k of SYMBOL_KEYED) if (data.meta[k] && p.symbol in data.meta[k]!) moves.push(MOVE_LABEL[k])
    if (moved.length) moves.push('wpis bilansu otwarcia')
    out.push({ account: top.account, old: p.symbol, id: makeId(), name: p.name || p.symbol, value: p.noPrice ? null : p.value, currency: p.valueCurrency, moves: skip ? [] : moves, kept: kept.map(op), ...(skip ? { skip } : {}) })
  }
  return out
}

/**
 * Zmiana symbolu aktywa kwotowego na rachunku (stary symbol → identyfikator albo odwrotnie przy cofnięciu).
 * Zwraca tylko zmienione wiersze. W przód za aktywem idzie tylko jego wpis bilansu otwarcia; ustawienia rachunku idą, gdy pod symbolem
 * nie zostaje żadna operacja; pozycja z niejasnym bilansem jest pomijana (patrz `splitOps`).
 * Cofnięcie (`from` jest identyfikatorem) przenosi z powrotem tylko to, co zapisano przy nadaniu: operacje z `tx`, bilans otwarcia aktywa
 * i ustawienia z `keys`. Wywołujący najpierw sprawdza `undoConflicts` – cofnięcia w ciemno nie ma.
 */
export function renameAssets(data: AssetData, renames: AssetRename[]): AssetChanges {
  const meta: AssetMeta = {}
  const touch = (k: keyof AssetMeta) => (meta[k] ??= { ...(data.meta[k] ?? {}) })
  const snaps = new Map<string, Snapshot>(), tx: AssetChanges['tx'] = [], done: AssetRename[] = []
  for (const r of renames) {
    const cur = snaps.get(r.account) ?? data.snapshots.find(s => s.account === r.account)
    if (!cur || (!amountPos(cur, r.from).length && !amountPos(cur.previous, r.from).length)) continue
    const fix = (ps: SnapshotPos[]) => ps.map(p => (p.symbol === r.from && p.category === AMOUNT ? { ...p, symbol: r.to } : p))
    const undo = isAssetId(r.from)
    const mine = data.tx.filter(t => t.account === r.account && t.symbol === r.from && t.id !== undefined)
    const from = r.account + SEP + r.from, to = r.account + SEP + r.to
    let moved: Tx[], settings: boolean
    if (undo) { moved = mine.filter(t => !r.tx || r.tx.includes(t.id!) || t.extId === openingId(r.account, r.from)); settings = true }
    else {
      const shared = unitPos(cur, r.from) || unitPos(cur.previous, r.from)
      const sp = splitOps(data.tx, r.account, r.from, shared)
      if (sp.skip) continue
      moved = sp.moved; settings = !shared && sp.kept.length === 0
    }
    snaps.set(r.account, { ...cur, positions: fix(cur.positions), ...(cur.previous ? { previous: { ...cur.previous, positions: fix(cur.previous.positions) } } : {}) })
    const keys: string[] = []
    const recorded = (k: string) => !undo || !r.keys || r.keys.includes(k)
    if (settings) for (const k of ACCOUNT_KEYED) {
      if (!recorded(k) || !data.meta[k] || !(from in (meta[k] ?? data.meta[k]!))) continue
      const m = touch(k)
      m[to] = m[from]; delete m[from]; keys.push(k)
      // #301: skład, którego dotyczy koszt, idzie razem z kosztem
      if (k === 'reportCosts' && data.meta.reportCostBasis) { const b = touch('reportCostBasis'); if (from in b) { b[to] = b[from]; delete b[from] } else delete b[to] }
    }
    for (const t of moved) tx.push({ id: t.id!, changes: { symbol: r.to, ...(t.extId === openingId(r.account, r.from) ? { extId: openingId(r.account, r.to) } : {}) } })
    // ustawienia wspólne dla symbolu: w przód kopiujemy (papier o tym symbolu zachowuje swoje), przy cofnięciu usuwamy kopię spod identyfikatora
    for (const k of SYMBOL_KEYED) {
      const src = meta[k] ?? data.meta[k]
      if (!recorded(k) || !src || !(r.from in src)) continue
      const m = touch(k)
      if (undo) { if (!(r.to in m)) m[r.to] = m[r.from]; delete m[r.from] } else m[r.to] = m[r.from]
      keys.push(k)
    }
    done.push({ account: r.account, from: r.from, to: r.to, tx: moved.map(t => t.id!), keys })
  }
  return { snapshots: [...snaps.values()], tx, meta, done }
}

/**
 * Co stoi na przeszkodzie cofnięciu nadania `r` (zapis w przód: `from` = stary symbol, `to` = identyfikator) – 3/4 audytora w #106.
 * Cofnięcie obejmuje tylko wpisy i ustawienia zmienione przy nadaniu. Jeśli po nadaniu coś dopisano albo zmieniono pod identyfikatorem,
 * cofnięcie tej pozycji jest wstrzymane i pokazuje powody – zamiast przepisać w ciemno także późniejsze wpisy.
 */
export function undoConflicts(data: AssetData, r: AssetRename): string[] {
  const out: string[] = []
  const n = (k: number, one: string, few: string, many: string) => `${k} ${k === 1 ? one : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 12 || k % 100 > 14) ? few : many}`
  const under = data.tx.filter(t => t.account === r.account && t.symbol === r.to && t.extId !== openingId(r.account, r.to))
  if (!r.tx) { if (under.length) out.push(`nadanie wykonała wcześniejsza wersja, która przenosiła wszystkie operacje symbolu i nie zapisała których; pod identyfikatorem ${under.length === 1 ? 'jest' : 'są'} ${n(under.length, 'operacja', 'operacje', 'operacji')} poza bilansem otwarcia`) }
  else {
    const later = under.filter(t => t.id === undefined || !r.tx!.includes(t.id))
    if (later.length) out.push(`po nadaniu pod identyfikator ${later.length === 1 ? 'trafiła' : 'trafiło'} ${n(later.length, 'nowa operacja', 'nowe operacje', 'nowych operacji')}`)
    const edited = data.tx.filter(t => t.id !== undefined && r.tx!.includes(t.id) && (t.account !== r.account || t.symbol !== r.to))
    if (edited.length) out.push(`${n(edited.length, 'operacja przeniesiona', 'operacje przeniesione', 'operacji przeniesionych')} przy nadaniu ma dziś inny symbol albo rachunek`)
  }
  const idKey = r.account + SEP + r.to, oldKey = r.account + SEP + r.from
  for (const k of ACCOUNT_KEYED) {
    const m = data.meta[k]
    if (!m || !(idKey in m)) continue
    if (r.keys && !r.keys.includes(k)) out.push(`${MOVE_LABEL[k]} aktywa wpisano po nadaniu`)
    else if (oldKey in m) out.push(`${MOVE_LABEL[k]}: pod dotychczasowym symbolem jest już inne ustawienie`)
  }
  for (const k of SYMBOL_KEYED) if (r.keys && !r.keys.includes(k) && data.meta[k] && r.to in data.meta[k]!) out.push(`${MOVE_LABEL[k].replace(' (kopia)', '')} aktywa ustawiono po nadaniu`)
  return out
}

/** Czy cofnięcie jest jeszcze możliwe: każdy nadany identyfikator nadal istnieje w stanie swojego rachunku. */
export const canUndoIds = (snapshots: Snapshot[], done: AssetRename[]) =>
  done.length > 0 && done.every(r => { const s = snapshots.find(x => x.account === r.account); return !!s && (amountPos(s, r.to).length > 0 || amountPos(s.previous, r.to).length > 0) })

const IMPORTED: Tx['source'][] = ['xtb', 'mbank', 'csv']
const show = (v: unknown) => (v && typeof v === 'object' ? `${(v as { price?: number }).price ?? '?'} ${(v as { currency?: string }).currency ?? ''}`.trim() : String(v))
function related(meta: AssetMeta, prices: { symbol: string; price: number; currency: string }[], account: string, id: string): string[] {
  const out = ACCOUNT_KEYED.filter(k => meta[k] && account + SEP + id in meta[k]!).map(k => `${MOVE_LABEL[k]}: ${show(meta[k]![account + SEP + id])}`)
  const p = prices.find(x => x.symbol === id)
  if (p) out.push(`cena w tabeli cen: ${p.price} ${p.currency}`)
  return out
}
export interface MisplacedOps { account: string; id: string; /** Symbol sprzed nadania, jeśli to urządzenie go pamięta. */ symbol?: string; ops: AssetOp[]
  /** Koszt, data zakupu i ceny zapisane dziś pod identyfikatorem – mogły należeć do papieru; do porównania z kopią, bez automatycznej zmiany. */ related: string[] }
/**
 * Kontrola wykonanych nadań (#106): operacje z ISIN albo z importu zapisane pod identyfikatorem aktywa kwotowego.
 * Aktywo wyceniane kwotą nie ma ISIN ani wierszy z pliku brokera – taka operacja to papier przepisany przez wcześniejszą wersję nadawania.
 */
export function misplacedOps(tx: Tx[], done: AssetRename[], meta: AssetMeta = {}, prices: { symbol: string; price: number; currency: string }[] = []): MisplacedOps[] {
  const out: MisplacedOps[] = []
  for (const t of tx) {
    if (!isAssetId(t.symbol) || t.id === undefined || !(t.isin || IMPORTED.includes(t.source))) continue
    let g = out.find(x => x.account === t.account && x.id === t.symbol)
    if (!g) { const symbol = done.find(r => r.account === t.account && r.to === t.symbol)?.from; out.push(g = { account: t.account, id: t.symbol!, ...(symbol ? { symbol } : {}), ops: [], related: related(meta, prices, t.account, t.symbol!) }) }
    g.ops.push(op(t))
  }
  return out
}
/** Przywraca wskazanym operacjom symbol papieru. Stan rachunku, bilans otwarcia i ustawienia aktywa zostają pod identyfikatorem. */
export function restoreOps(tx: Tx[], g: Pick<MisplacedOps, 'account' | 'id'>, symbol: string): AssetChanges['tx'] {
  const sym = symbol.trim().toUpperCase()
  if (!sym || isAssetId(sym)) return []
  return misplacedOps(tx.filter(t => t.account === g.account && t.symbol === g.id), []).flatMap(x => x.ops).map(o => ({ id: o.id, changes: { symbol: sym } }))
}
