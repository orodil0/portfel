/**
 * 05: różnice między operacjami na urządzeniu a operacjami w kopii – podgląd przed przywróceniem pokazuje, co konkretnie
 * dojdzie, co zniknie i co się różni, a nie tylko liczby wierszy. Dwie kopie z tą samą liczbą operacji dają różne podglądy.
 */
export interface DiffTx { extId?: string; account: string; date: string; type: string; symbol?: string; quantity?: number; amount?: number; price?: number; fee?: number; currency?: string; [k: string]: unknown }
export interface DiffSample { account: string; date: string; type: string; symbol?: string; quantity: number; amount: number; price: number; currency: string }
export interface BackupDiff {
  /** Tylko w kopii (dojdą), identyczne (bez zmian), ten sam klucz i inna treść (wersja z kopii zastąpi lokalną), tylko na urządzeniu (zostaną usunięte). */
  added: number; same: number; conflicts: number; localOnly: number
  samples: { added: DiffSample[]; conflicts: DiffSample[]; localOnly: DiffSample[] }
  /** Zakres dat operacji (RRRR-MM-DD) na urządzeniu i w kopii; null przy braku operacji. */
  range: { local: [string, string] | null; backup: [string, string] | null }
  /** Rachunki (klucze) obecne tylko po jednej stronie. */
  accounts: { onlyBackup: string[]; onlyLocal: string[] }
  /** Kopia ma mniej operacji albo kończy się wcześniej niż dane na urządzeniu – przywrócenie cofa stan. */
  older: boolean
}

export const DIFF_SAMPLES = 5
const day = (s: unknown) => String(s ?? '').slice(0, 10)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
/** Klucz operacji: identyfikator z importu albo skrót rachunek|data|typ|symbol|ilość|kwota. */
export const diffKey = (t: DiffTx) => t.extId ? `x:${t.extId}` : `h:${t.account}|${day(t.date)}|${t.type}|${t.symbol ?? ''}|${num(t.quantity)}|${num(t.amount)}`
/** Ta sama treść operacji: wszystkie pola poza numerem wiersza w bazie, bez względu na kolejność pól. */
function sameBody(a: DiffTx, b: DiffTx) {
  let n = 0
  for (const k in a) {
    if (k === 'id' || a[k] === undefined) continue
    n++
    const x = a[k], y = b[k]
    if (x !== y && (typeof x !== 'object' || typeof y !== 'object' || JSON.stringify(x) !== JSON.stringify(y))) return false
  }
  for (const k in b) if (k !== 'id' && b[k] !== undefined) n--
  return n === 0
}
const sample = (t: DiffTx): DiffSample => ({ account: t.account, date: day(t.date), type: t.type, ...(t.symbol ? { symbol: t.symbol } : {}), quantity: num(t.quantity), amount: num(t.amount), price: num(t.price), currency: t.currency ?? 'PLN' })
const range = (tx: DiffTx[]): [string, string] | null => {
  if (!tx.length) return null
  let lo = day(tx[0].date), hi = lo
  for (const t of tx) { const d = day(t.date); if (d < lo) lo = d; if (d > hi) hi = d }
  return [lo, hi]
}

/**
 * Porównanie jako multizbiór: dwie identyczne wpłaty tego samego dnia bez identyfikatora to dwa wpisy, nie jeden.
 * Pod jednym kluczem najpierw parujemy wpisy o identycznej treści, potem pozostałe jako „różniące się”, reszta to dodane albo tylko lokalne.
 */
export function diffBackup(local: { tx: DiffTx[]; accounts?: { key: string }[] }, backup: { tx?: DiffTx[]; accounts?: { key: string }[] }): BackupDiff {
  const theirs = backup.tx ?? []
  // pod jednym kluczem zwykle jest jeden wpis; wpisy lokalne bez pary zostają na liście
  const byKey = new Map<string, DiffTx[]>()
  for (const t of local.tx) { const k = diffKey(t), g = byKey.get(k); if (g) g.push(t); else byKey.set(k, [t]) }
  const out: BackupDiff = { added: 0, same: 0, conflicts: 0, localOnly: 0, samples: { added: [], conflicts: [], localOnly: [] }, range: { local: range(local.tx), backup: range(theirs) }, accounts: { onlyBackup: [], onlyLocal: [] }, older: false }
  const push = (list: DiffSample[], t: DiffTx) => { if (list.length < DIFF_SAMPLES) list.push(sample(t)) }
  // 1. identyczne schodzą z listy lokalnych; pozostałe z kopii czekają na parę o tym samym kluczu
  const waiting = new Map<string, DiffTx[]>()
  for (const t of theirs) {
    const k = diffKey(t), g = byKey.get(k), i = g ? g.findIndex(x => sameBody(x, t)) : -1
    if (i >= 0) { g!.splice(i, 1); out.same++; continue }
    const w = waiting.get(k); if (w) w.push(t); else waiting.set(k, [t])
  }
  // 2. ten sam klucz, inna treść = różniące się; reszta to tylko lokalne albo dodane
  for (const [k, left] of byKey) {
    if (!left.length) continue
    const w = waiting.get(k) ?? [], pairs = Math.min(left.length, w.length)
    out.conflicts += pairs
    for (let i = 0; i < pairs; i++) push(out.samples.conflicts, w[i])
    for (let i = pairs; i < left.length; i++) { out.localOnly++; push(out.samples.localOnly, left[i]) }
    for (let i = pairs; i < w.length; i++) { out.added++; push(out.samples.added, w[i]) }
    waiting.delete(k)
  }
  for (const w of waiting.values()) for (const t of w) { out.added++; push(out.samples.added, t) }
  if (backup.accounts) {
    const mine = new Set((local.accounts ?? []).map(a => a.key)), other = new Set(backup.accounts.map(a => a.key))
    out.accounts.onlyBackup = [...other].filter(k => !mine.has(k)).sort()
    out.accounts.onlyLocal = [...mine].filter(k => !other.has(k)).sort()
  }
  const lr = out.range.local, br = out.range.backup
  out.older = theirs.length < local.tx.length || (!!lr && (!br || br[1] < lr[1]))
  return out
}
