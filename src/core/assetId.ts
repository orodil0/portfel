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

export interface AmountIdItem { account: string; old: string; id: string; name: string; value: number | null; currency: string
  /** Co idzie za aktywem: nazwy ustawień i liczba operacji. */ moves: string[] }
export interface AssetRename { account: string; from: string; to: string }
export interface AssetData { snapshots: Snapshot[]; tx: Tx[]; meta: AssetMeta }
export interface AssetChanges { snapshots: Snapshot[]; tx: { id: number; changes: Partial<Tx> }[]; meta: AssetMeta }

const MOVE_LABEL: Record<string, string> = { reportCosts: 'koszt zakupu', reportDates: 'data zakupu', accountPrices: 'cena przypisana do rachunku', classOverrides: 'klasyfikacja (kopia)', okiOverrides: 'kwalifikacja OKI (kopia)' }
const amountPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).filter(p => p.symbol === symbol && p.category === AMOUNT)
const unitPos = (s: Snapshot | undefined, symbol: string) => (s?.positions ?? []).some(p => p.symbol === symbol && p.category !== AMOUNT)

/** Aktywa kwotowe ze starym symbolem (z nazwy): jedno na rachunek i symbol, z bieżącego albo poprzedniego stanu. */
export function legacyAmountAssets(data: AssetData, makeId: () => string = () => newAssetId()): AmountIdItem[] {
  const out: AmountIdItem[] = []
  for (const top of data.snapshots) for (const s of [top, top.previous]) for (const p of s?.positions ?? []) {
    if (p.category !== AMOUNT || isAssetId(p.symbol) || out.some(x => x.account === top.account && x.old === p.symbol)) continue
    const key = top.account + SEP + p.symbol
    // rachunek, który pod tym samym symbolem ma też papier w sztukach (w drugim ze stanów), zachowuje ustawienia przy papierze
    const shared = unitPos(top, p.symbol) || unitPos(top.previous, p.symbol)
    const moves = shared ? [] : ACCOUNT_KEYED.filter(k => data.meta[k] && key in data.meta[k]!).map(k => MOVE_LABEL[k])
    for (const k of SYMBOL_KEYED) if (data.meta[k] && p.symbol in data.meta[k]!) moves.push(MOVE_LABEL[k])
    const n = shared ? 0 : data.tx.filter(t => t.account === top.account && t.symbol === p.symbol).length
    if (n) moves.push(`${n} ${n === 1 ? 'operacja' : 'operacji'} w historii rachunku`)
    out.push({ account: top.account, old: p.symbol, id: makeId(), name: p.name || p.symbol, value: p.noPrice ? null : p.value, currency: p.valueCurrency, moves })
  }
  return out
}

/**
 * Zmiana symbolu aktywa kwotowego na rachunku (stary symbol → identyfikator albo odwrotnie przy cofnięciu).
 * Zwraca tylko zmienione wiersze. Ustawienia rachunku i operacje idą za aktywem, chyba że rachunek ma pod tym symbolem także papier w sztukach.
 */
export function renameAssets(data: AssetData, renames: AssetRename[]): AssetChanges {
  const meta: AssetMeta = {}
  const touch = (k: keyof AssetMeta) => (meta[k] ??= { ...(data.meta[k] ?? {}) })
  const snaps = new Map<string, Snapshot>(), tx: AssetChanges['tx'] = []
  for (const r of renames) {
    const cur = snaps.get(r.account) ?? data.snapshots.find(s => s.account === r.account)
    if (!cur || (!amountPos(cur, r.from).length && !amountPos(cur.previous, r.from).length)) continue
    const fix = (ps: SnapshotPos[]) => ps.map(p => (p.symbol === r.from && p.category === AMOUNT ? { ...p, symbol: r.to } : p))
    const shared = unitPos(cur, r.from) || unitPos(cur.previous, r.from)
    snaps.set(r.account, { ...cur, positions: fix(cur.positions), ...(cur.previous ? { previous: { ...cur.previous, positions: fix(cur.previous.positions) } } : {}) })
    if (!shared) {
      for (const k of ACCOUNT_KEYED) { const from = r.account + SEP + r.from; if (data.meta[k] && from in (meta[k] ?? data.meta[k]!)) { const m = touch(k); m[r.account + SEP + r.to] = m[from]; delete m[from] } }
      for (const t of data.tx) if (t.account === r.account && t.symbol === r.from && t.id !== undefined)
        tx.push({ id: t.id, changes: { symbol: r.to, ...(t.extId === `opening:${r.account}:${r.from}` ? { extId: `opening:${r.account}:${r.to}` } : {}) } })
    }
    // ustawienia wspólne dla symbolu: w przód kopiujemy (papier o tym symbolu zachowuje swoje), przy cofnięciu usuwamy kopię spod identyfikatora
    for (const k of SYMBOL_KEYED) {
      const src = meta[k] ?? data.meta[k]
      if (!src || !(r.from in src)) continue
      const m = touch(k)
      if (isAssetId(r.from)) { if (!(r.to in m)) m[r.to] = m[r.from]; delete m[r.from] } else m[r.to] = m[r.from]
    }
  }
  return { snapshots: [...snaps.values()], tx, meta }
}

/** Czy cofnięcie jest jeszcze możliwe: każdy nadany identyfikator nadal istnieje w stanie swojego rachunku. */
export const canUndoIds = (snapshots: Snapshot[], done: AssetRename[]) =>
  done.length > 0 && done.every(r => { const s = snapshots.find(x => x.account === r.account); return !!s && (amountPos(s, r.to).length > 0 || amountPos(s.previous, r.to).length > 0) })
