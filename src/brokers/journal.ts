/**
 * Dziennik importów (etap 4): co każdy import zmienił – podstawa listy importów i „Cofnij”.
 *
 * – Operacja wie, które importy ją zawierały (`Tx.imports`). Znacznik dostają tylko operacje dodane od tej wersji; starsze nie mają
 *   dowodu pochodzenia, więc nie są oznaczane wstecz i cofnięcie nigdy ich nie usuwa.
 * – Pozostałe zmiany (rachunek, raport, ceny, wyceny dzienne, rejestr spraw, przypisania, poprawione wpisy) są zapisane jako
 *   „wiersz sprzed + skrót wiersza po”. Cofnięcie przywraca wiersz tylko wtedy, gdy nadal wygląda jak po tym imporcie – późniejszy
 *   import albo decyzja użytkownika zostają.
 * – Dziennik zapisuje się w tej samej transakcji co import. Stany „sprzed” trzymamy dla ostatnich importów; starsze zostają na
 *   liście bez przycisku.
 */
import Dexie, { type Table } from 'dexie'
import { db, getMeta, setMeta } from '../db'
import type { Tx } from '../core/types'
import { hash } from './hash'
import { bringsNew, confirm as confirmFacts, type Observation } from '../core/instruments'
import { readRegistry, writeRegistry } from './instruments'
import { JOURNAL_KEY, UNDO_KEPT, JOURNAL_MAX, UNDO_BYTES, JOURNAL_META as META, JOURNAL_TABLES, validJournal, journalFor, beforeFits, type JournalTable, type JournalChange, type JournalEntry, type Journal, type ShadowRow, ECHO_TABLES } from '../core/importJournal'

export { JOURNAL_KEY, UNDO_KEPT, JOURNAL_MAX, UNDO_BYTES, validJournal, journalFor, beforeFits }
export type { JournalTable, JournalChange, JournalEntry, Journal, ShadowRow }

/** Zapis niezależny od kolejności pól. */
export const stable = (v: unknown): string => v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().filter(k => (v as any)[k] !== undefined).map(k => `${k}:${stable((v as any)[k])}`).join(',')}}` : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : JSON.stringify(v) ?? 'null'
/** Skrót wiersza; pochodzenie operacji (`imports`) nie należy do jej treści. */
export const rowHash = (table: JournalTable, row: unknown) => {
  if (table === 'tx' && row && typeof row === 'object') { const { imports: _i, ...rest } = row as Tx; row = rest }
  const s = stable(row)
  return `${hash(s)}.${s.length}`
}

export const readJournal = async (): Promise<Journal> => ({ seq: 0, entries: [], ...(await getMeta<Partial<Journal>>(JOURNAL_KEY, {})) })

const TABLES = JOURNAL_TABLES
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

/** Zmiany zapisane w jednej transakcji: wiersz sprzed pierwszej zmiany każdego klucza. Operacje dodane liczymy bez czytania ich z powrotem. */
export interface Watch { seen: Map<string, { table: JournalTable; key: unknown; before: unknown }>; added: number; bare: number[]; stop(): void }

/**
 * Zaczyna śledzić zapisy bieżącej transakcji (i jej transakcji zagnieżdżonych). Zapisy innych transakcji – np. równoległego importu –
 * są pomijane. Bez czytania tabel: duży plik nie płaci za dziennik drugim odczytem historii.
 */
export function watch(): Watch {
  const root = Dexie.currentTransaction
  const mine = (t: any) => { for (; t; t = t.parent) if (t === root) return true; return false }
  const w: Watch = { seen: new Map(), added: 0, bare: [], stop: () => { for (const f of off) f() } }
  const off: (() => void)[] = []
  for (const table of TABLES) {
    const tb = (db as any)[table] as Table<any, any>
    const note = (key: unknown, before: unknown) => {
      if (table === 'meta' && !META.includes(key as string)) return
      const k = `${table}\n${JSON.stringify(key)}`
      if (!w.seen.has(k)) w.seen.set(k, { table, key, before })
    }
    const creating = function (this: any, primKey: unknown, obj: any, trans: unknown) {
      if (!mine(trans)) return
      if (table === 'tx') { w.added++; if (!obj.imports) this.onsuccess = (k: number) => { w.bare.push(k) }; return }
      if (primKey !== undefined && primKey !== null) note(primKey, null); else this.onsuccess = (k: unknown) => note(k, null)
    }
    const updating = (_mods: unknown, primKey: unknown, obj: unknown, trans: unknown) => { if (mine(trans)) note(primKey, clone(obj)) }
    const deleting = (primKey: unknown, obj: unknown, trans: unknown) => { if (mine(trans)) note(primKey, clone(obj)) }
    tb.hook('creating', creating); tb.hook('updating', updating); tb.hook('deleting', deleting)
    off.push(() => { tb.hook('creating').unsubscribe(creating); tb.hook('updating').unsubscribe(updating); tb.hook('deleting').unsubscribe(deleting) })
  }
  return w
}

/** Identyfikator, jaki dostanie następna pozycja dziennika – nowe operacje niosą go od chwili zapisu. */
export const nextId = async () => `i${((await readJournal()).seq + 1).toString(36)}-${Math.random().toString(36).slice(2, 8)}` // losowa końcówka: identyfikator z innej kopii albo urządzenia nie pomyli się z tutejszym

export interface Recorded { id: string; file: string; print: string; broker: string; accounts: string[]; same: number
  /** Zapisane operacje rozpoznane przez plik (do potwierdzenia pochodzenia). */
  recognised: number[]
  /** Fakty o walorach, które podaje plik (spis walorów). */
  facts: Observation[]
  /** Koszty nabycia podane przez raport z pliku (symbol, ilość, koszt, ISIN z pliku – '' gdy go nie podawał). */
  costs?: [string, number, number, string?][]
  bare?: [string, number, string][]
  report?: [string, string]
  /** Starszy raport pominięty przy zapisie. */
  shadow?: ShadowRow[]
  /** Powód, dla którego importu nie da się cofnąć (np. zastąpił wcześniejszą historię). */
  noUndo?: string }

/**
 * Zapisuje pozycję dziennika – wywoływane w transakcji importu, po wszystkich zapisach. Ponowny import tego samego pliku, który
 * niczego nie zmienił, nie zostawia śladu (dane się nie zmieniają, więc kopia zapasowa pozostaje aktualna).
 */
async function changesOf(w: Watch) {
  w.stop()
  const changes: JournalChange[] = []
  const echo: NonNullable<JournalEntry['echo']> = []
  let removed = 0
  for (const { table, key, before } of w.seen.values()) {
    const now = await ((db as any)[table] as Table<any, any>).where(':id').equals(key as any).first()
    const cur = table === 'meta' ? now?.value : now, was = table === 'meta' && before ? (before as { value: unknown }).value : before
    if (cur === undefined) { if (was === null) continue; if (table === 'tx') removed++; else changes.push({ table, key, before: was, after: '' }); continue }
    const h = rowHash(table, cur)
    if (was === null || h !== rowHash(table, was)) changes.push({ table, key, before: was, after: h })
    // zapis bez zmian to nie zmiana, ale dowód, że te dane są też w tym pliku – wystarczy klucz i skrót
    else if (ECHO_TABLES.includes(table)) echo.push([table, key, h])
  }
  return { changes, echo, removed }
}

/**
 * Dopisuje do pozycji dziennika zmiany zrobione dla niej po zapisie pliku (kontrola z raportem na końcu paczki) – w transakcji tych
 * zmian. Gdy pozycji nie ma albo nie da się jej już cofnąć, nic nie robi.
 */
export async function amend(w: Watch, id: string): Promise<void> {
  const { changes } = await changesOf(w)
  if (!changes.length) return
  const j = await readJournal(), e = j.entries.find(x => x.id === id)
  if (!e?.changes || e.undone) return
  for (const c of changes) {
    const at = e.changes.findIndex(x => x.table === c.table && stable(x.key) === stable(c.key))
    if (at < 0) e.changes.push(c); else e.changes[at] = { ...e.changes[at]!, after: c.after }
  }
  await setMeta(JOURNAL_KEY, j)
}

export async function record(w: Watch, r: Recorded): Promise<void> {
  const { changes, echo, removed } = await changesOf(w)
  const shadow = r.shadow ?? []
  const j = await readJournal()
  // ten sam plik = ta sama treść, także pod inną nazwą
  const again = j.entries.some(e => e.print === r.print && !e.undone)
  // #318: ten sam plik wczytany ponownie uzupełnia starszy wpis o pełny raport – od tej chwili jest on źródłem kosztu
  const older = j.entries.find(e => e.print === r.print && !e.undone && !e.report && !!r.report && e.accounts.includes(r.report[0]))
  if (older && r.report) { older.report = r.report; if (r.costs?.length) older.costs = r.costs; if (r.bare) older.bare = r.bare; await setMeta(JOURNAL_KEY, j) }
  const registry = await readRegistry()
  // fakt, którego spis jeszcze nie ma, to też zmiana – także przy ponownym imporcie pliku sprzed spisu
  if (!w.added && !changes.length && !removed && !bringsNew(registry, r.facts) && (again || (!r.recognised.length && !echo.length && !shadow.length))) return
  const costs = r.costs ?? []
  const id = r.id
  j.seq++
  // pochodzenie: nowe operacje należą do tego importu (operacje z pliku mają znacznik od zapisu; tu dochodzą wpisy dodane obok nich,
  // np. bilans otwarcia); rozpoznane dostają potwierdzenie tylko, gdy same mają dowód pochodzenia
  if (w.bare.length) await db.tx.where(':id').anyOf(w.bare).modify(t => { t.imports = [id] })
  const confirm = (await db.tx.bulkGet(r.recognised)).filter((t): t is Tx => !!t?.imports && !t.imports.includes(id))
  if (confirm.length) await db.tx.bulkPut(confirm.map(t => ({ ...t, imports: [...t.imports!, id] })))
  const noUndo = r.noUndo ?? (removed ? 'import usunął wcześniejsze wpisy – nie da się ich bezpiecznie przywrócić' : undefined)
  j.entries.push({ id, at: new Date().toISOString(), file: r.file, print: r.print, broker: r.broker, accounts: r.accounts, added: w.added, same: r.same, marked: true, ...(costs.length ? { costs } : {}), ...(r.bare ? { bare: r.bare } : {}), ...(r.report ? { report: r.report } : {}), ...(echo.length ? { echo } : {}), ...(shadow.length ? { shadow } : {}), ...(noUndo ? { noUndo } : { changes }) })
  await setMeta(JOURNAL_KEY, trim(j))
  if (r.facts.length) await writeRegistry(confirmFacts(registry, r.facts, id))
}

/** Stan „sprzed” tylko dla ostatnich importów; lista ma ograniczoną długość. */
export function trim(j: Journal): Journal {
  const entries = j.entries.slice(-JOURNAL_MAX)
  let kept = 0, size = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (!e.changes) continue
    size += JSON.stringify(e.changes).length
    if (++kept > UNDO_KEPT || size > UNDO_BYTES) entries[i] = (({ changes: _c, ...rest }) => ({ ...rest, noUndo: 'starszy import – stan sprzed nie jest już przechowywany' }))(e)
  }
  return { seq: j.seq, entries }
}
