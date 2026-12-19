import { gapsBefore, openingId } from './opening'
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
export const symLabel = (symbol: string | undefined | null) => (isAssetId(symbol) ? names.get(symbol!) ?? 'Aktywo wyceniane kwotą' : symbol ?? '')

const SEP = '§'
/** Ustawienia z kluczem „rachunek§symbol” – idą za aktywem. */
export const ACCOUNT_KEYED = ['reportCosts', 'reportDates', 'accountPrices'] as const
/** Ustawienia z kluczem „symbol” wspólnym dla rachunków – kopiujemy, żeby papier o tym samym symbolu zachował swoje. */
export const SYMBOL_KEYED = ['classOverrides', 'okiOverrides'] as const
export type AssetMeta = Partial<Record<(typeof ACCOUNT_KEYED)[number] | (typeof SYMBOL_KEYED)[number], Record<string, unknown>>>

/** Operacja pokazywana w podglądzie i w kontroli wykonanych nadań. */
export interface AssetOp { id: number; date: string; type: Tx['type']; isin?: string; source: Tx['source']; quantity: number }
export interface AmountIdItem { account: string; old: string; id: string; name: string; value: number | null; currency: string
  /** Co idzie za aktywem: nazwy ustawień i wpis bilansu otwarcia. */ moves: string[]
  /** Operacje rachunku pod tym samym symbolem, które zostają przy papierze (stary symbol). */ kept: AssetOp[] }
/** `tx` – id operacji przeniesionych razem z aktywem (do cofnięcia). Brak pola = nadanie sprzed poprawki: przenosiło wszystkie operacje symbolu. */
export interface AssetRename { account: string; from: string; to: string; tx?: number[] }
export interface AssetData { snapshots: Snapshot[]; tx: Tx[]; meta: AssetMeta }
export interface AssetChanges { snapshots: Snapshot[]; tx: { id: number; changes: Partial<Tx> }[]; meta: AssetMeta; /** Wykonane zmiany z id przeniesionych operacji – do zapisania na potrzeby cofnięcia. */ done: AssetRename[] }

const MOVE_LABEL: Record<string, string> = { reportCosts: 'koszt zakupu', reportDates: 'data zakupu', accountPrices: 'cena przypisana do rachunku', classOverrides: 'klasyfikacja (kopia)', okiOverrides: 'kwalifikacja OKI (kopia)' }
const amountPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).filter(p => p.symbol === symbol && p.category === AMOUNT)
const unitPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).some(p => p.symbol === symbol && p.category !== AMOUNT)
const op = (t: Tx): AssetOp => ({ id: t.id!, date: t.date, type: t.type, ...(t.isin ? { isin: t.isin } : {}), source: t.source, quantity: t.quantity })

/**
 * Operacje rachunku pod symbolem aktywa kwotowego: co idzie za aktywem, a co zostaje (weryfikacja audytora w #106).
 * Za aktywem idzie wyłącznie jego wpis bilansu otwarcia (źródło „opening”, extId „opening:rachunek:symbol”, bez ISIN).
 * Każda inna operacja – zakup lub sprzedaż papieru, dywidenda, wpis ręczny – zostaje pod dotychczasowym symbolem.
 * Bilans też zostaje, gdy rachunek ma pod tym symbolem papier w stanie (`shared`) albo gdy pozostałe operacje zaczynają się
 * od sprzedaży bez zakupu: wtedy ten sam wpis bilansu pokrywa brakujące sztuki papieru i nie da się go przypisać jednemu z dwóch.
 */
function splitOps(tx: Tx[], account: string, symbol: string, shared: boolean): { moved: Tx[]; kept: Tx[] } {
  const all = tx.filter(t => t.account === account && t.symbol === symbol && t.id !== undefined)
  const opening = (t: Tx) => t.source === 'opening' && t.extId === openingId(account, symbol) && !t.isin
  const rest = all.filter(t => !opening(t))
  if (shared || gapsBefore(rest, account, '9999').has(symbol)) return { moved: [], kept: all }
  return { moved: all.filter(opening), kept: rest }
}

/** Aktywa kwotowe ze starym symbolem (z nazwy): jedno na rachunek i symbol, z bieżącego albo poprzedniego stanu. */
export function legacyAmountAssets(data: AssetData, makeId: () => string = () => newAssetId()): AmountIdItem[] {
  const out: AmountIdItem[] = []
  for (const top of data.snapshots) for (const s of [top, top.previous]) for (const p of s?.positions ?? []) {
    if (p.category !== AMOUNT || isAssetId(p.symbol) || out.some(x => x.account === top.account && x.old === p.symbol)) continue
    const key = top.account + SEP + p.symbol
    // rachunek, który pod tym samym symbolem ma też papier w sztukach (w drugim ze stanów), zachowuje ustawienia przy papierze
    const shared = unitPos(top, p.symbol) || unitPos(top.previous, p.symbol)
    const { moved, kept } = splitOps(data.tx, top.account, p.symbol, shared)
    // ustawienia rachunku idą za aktywem tylko wtedy, gdy pod tym symbolem nie zostaje żadna operacja
    const moves = shared || kept.length ? [] : ACCOUNT_KEYED.filter(k => data.meta[k] && key in data.meta[k]!).map(k => MOVE_LABEL[k])
    for (const k of SYMBOL_KEYED) if (data.meta[k] && p.symbol in data.meta[k]!) moves.push(MOVE_LABEL[k])
    if (moved.length) moves.push('wpis bilansu otwarcia')
    out.push({ account: top.account, old: p.symbol, id: makeId(), name: p.name || p.symbol, value: p.noPrice ? null : p.value, currency: p.valueCurrency, moves, kept: kept.map(op) })
  }
  return out
}

/**
 * Zmiana symbolu aktywa kwotowego na rachunku (stary symbol → identyfikator albo odwrotnie przy cofnięciu).
 * Zwraca tylko zmienione wiersze. W przód za aktywem idzie tylko jego wpis bilansu otwarcia; ustawienia rachunku idą, gdy pod symbolem
 * nie zostaje żadna operacja (patrz `splitOps`). Cofnięcie przenosi z powrotem operacje zapisane w `tx` i bilans otwarcia aktywa;
 * nadanie sprzed poprawki (bez `tx`) cofa wszystko spod identyfikatora – także papier przepisany wtedy przez pomyłkę.
 */
export function renameAssets(data: AssetData, renames: AssetRename[]): AssetChanges {
  const meta: AssetMeta = {}
  const touch = (k: keyof AssetMeta) => (meta[k] ??= { ...(data.meta[k] ?? {}) })
  const snaps = new Map<string, Snapshot>(), tx: AssetChanges['tx'] = [], done: AssetRename[] = []
  for (const r of renames) {
    const cur = snaps.get(r.account) ?? data.snapshots.find(s => s.account === r.account)
    if (!cur || (!amountPos(cur, r.from).length && !amountPos(cur.previous, r.from).length)) continue
    const fix = (ps: SnapshotPos[]) => ps.map(p => (p.symbol === r.from && p.category === AMOUNT ? { ...p, symbol: r.to } : p))
    const shared = unitPos(cur, r.from) || unitPos(cur.previous, r.from)
    snaps.set(r.account, { ...cur, positions: fix(cur.positions), ...(cur.previous ? { previous: { ...cur.previous, positions: fix(cur.previous.positions) } } : {}) })
    const mine = data.tx.filter(t => t.account === r.account && t.symbol === r.from && t.id !== undefined)
    const from = r.account + SEP + r.from, to = r.account + SEP + r.to
    let moved: Tx[], settings: boolean
    if (isAssetId(r.from)) { // cofnięcie
      moved = r.tx ? mine.filter(t => r.tx!.includes(t.id!) || t.extId === openingId(r.account, r.from)) : mine
      settings = true
    } else { const sp = splitOps(data.tx, r.account, r.from, shared); moved = sp.moved; settings = !shared && sp.kept.length === 0 }
    if (settings) for (const k of ACCOUNT_KEYED) {
      if (!data.meta[k] || !(from in (meta[k] ?? data.meta[k]!))) continue
      const m = touch(k)
      if (!(to in m)) m[to] = m[from] // przy cofnięciu ustawienie papieru pod starym symbolem ma pierwszeństwo
      delete m[from]
    }
    for (const t of moved) tx.push({ id: t.id!, changes: { symbol: r.to, ...(t.extId === openingId(r.account, r.from) ? { extId: openingId(r.account, r.to) } : {}) } })
    done.push({ account: r.account, from: r.from, to: r.to, tx: moved.map(t => t.id!) })
    // ustawienia wspólne dla symbolu: w przód kopiujemy (papier o tym symbolu zachowuje swoje), przy cofnięciu usuwamy kopię spod identyfikatora
    for (const k of SYMBOL_KEYED) {
      const src = meta[k] ?? data.meta[k]
      if (!src || !(r.from in src)) continue
      const m = touch(k)
      if (isAssetId(r.from)) { if (!(r.to in m)) m[r.to] = m[r.from]; delete m[r.from] } else m[r.to] = m[r.from]
    }
  }
  return { snapshots: [...snaps.values()], tx, meta, done }
}

/** Czy cofnięcie jest jeszcze możliwe: każdy nadany identyfikator nadal istnieje w stanie swojego rachunku. */
export const canUndoIds = (snapshots: Snapshot[], done: AssetRename[]) =>
  done.length > 0 && done.every(r => { const s = snapshots.find(x => x.account === r.account); return !!s && (amountPos(s, r.to).length > 0 || amountPos(s.previous, r.to).length > 0) })

const IMPORTED: Tx['source'][] = ['xtb', 'mbank', 'csv']
export interface MisplacedOps { account: string; id: string; /** Symbol sprzed nadania, jeśli to urządzenie go pamięta. */ symbol?: string; ops: AssetOp[] }
/**
 * Kontrola wykonanych nadań (#106): operacje z ISIN albo z importu zapisane pod identyfikatorem aktywa kwotowego.
 * Aktywo wyceniane kwotą nie ma ISIN ani wierszy z pliku brokera – taka operacja to papier przepisany przez wcześniejszą wersję nadawania.
 */
export function misplacedOps(tx: Tx[], done: AssetRename[]): MisplacedOps[] {
  const out: MisplacedOps[] = []
  for (const t of tx) {
    if (!isAssetId(t.symbol) || t.id === undefined || !(t.isin || IMPORTED.includes(t.source))) continue
    let g = out.find(x => x.account === t.account && x.id === t.symbol)
    if (!g) { const symbol = done.find(r => r.account === t.account && r.to === t.symbol)?.from; out.push(g = { account: t.account, id: t.symbol!, ...(symbol ? { symbol } : {}), ops: [] }) }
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
