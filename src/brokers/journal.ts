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

export const JOURNAL_KEY = 'importJournal'
/** Ile ostatnich importów przechowuje stan „sprzed” potrzebny do cofnięcia i ile pozycji ma lista. */
export const UNDO_KEPT = 10, JOURNAL_MAX = 200
/** Ustawienia, które import może zmienić. */
const META = ['accountAliases', 'importLinks', 'importChoices', 'columnAliases']

export type JournalTable = 'tx' | 'accounts' | 'snapshots' | 'prices' | 'valuations' | 'issues' | 'meta'
/** Zmiana jednego wiersza: `before` – wiersz sprzed importu (null = nie istniał), `after` – skrót wiersza po imporcie ('' = usunięty). */
export interface JournalChange { table: JournalTable; /** Klucz główny wiersza. */ key: unknown; before: unknown; after: string }
export interface JournalEntry {
  id: string
  at: string
  file: string
  /** Odcisk treści pliku. */
  print: string
  broker: string
  /** Rachunki docelowe. */
  accounts: string[]
  added: number
  /** Operacje z pliku, które już były w aplikacji. */
  same: number
  /** Zmiany do cofnięcia; brak = bez przycisku „Cofnij” (powód w `noUndo`). */
  changes?: JournalChange[]
  noUndo?: string
  /** Kiedy import został cofnięty. */
  undone?: string
}
export interface Journal { seq: number; entries: JournalEntry[] }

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

const TABLES: JournalTable[] = ['tx', 'accounts', 'snapshots', 'prices', 'valuations', 'issues', 'meta']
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
export const nextId = async () => `i${((await readJournal()).seq + 1).toString(36)}`

export interface Recorded { id: string; file: string; print: string; broker: string; accounts: string[]; same: number
  /** Zapisane operacje rozpoznane przez plik (do potwierdzenia pochodzenia). */
  recognised: number[]
  /** Powód, dla którego importu nie da się cofnąć (np. zastąpił wcześniejszą historię). */
  noUndo?: string }

/**
 * Zapisuje pozycję dziennika – wywoływane w transakcji importu, po wszystkich zapisach. Ponowny import tego samego pliku, który
 * niczego nie zmienił, nie zostawia śladu (dane się nie zmieniają, więc kopia zapasowa pozostaje aktualna).
 */
export async function record(w: Watch, r: Recorded): Promise<void> {
  w.stop()
  const changes: JournalChange[] = []
  let removed = 0
  for (const { table, key, before } of w.seen.values()) {
    const now = await ((db as any)[table] as Table<any, any>).where(':id').equals(key as any).first()
    const cur = table === 'meta' ? now?.value : now, was = table === 'meta' && before ? (before as { value: unknown }).value : before
    if (cur === undefined) { if (was === null) continue; if (table === 'tx') removed++; else changes.push({ table, key, before: was, after: '' }); continue }
    const h = rowHash(table, cur)
    if (was === null || h !== rowHash(table, was)) changes.push({ table, key, before: was, after: h })
  }
  const j = await readJournal()
  // ten sam plik = ta sama treść, także pod inną nazwą
  const again = j.entries.some(e => e.print === r.print && !e.undone)
  if (!w.added && !changes.length && !removed && (again || !r.recognised.length)) return
  const id = r.id
  j.seq++
  // pochodzenie: nowe operacje należą do tego importu (operacje z pliku mają znacznik od zapisu; tu dochodzą wpisy dodane obok nich,
  // np. bilans otwarcia); rozpoznane dostają potwierdzenie tylko, gdy same mają dowód pochodzenia
  if (w.bare.length) await db.tx.where(':id').anyOf(w.bare).modify(t => { t.imports = [id] })
  const confirm = (await db.tx.bulkGet(r.recognised)).filter((t): t is Tx => !!t?.imports && !t.imports.includes(id))
  if (confirm.length) await db.tx.bulkPut(confirm.map(t => ({ ...t, imports: [...t.imports!, id] })))
  const noUndo = r.noUndo ?? (removed ? 'import usunął wcześniejsze wpisy – nie da się ich bezpiecznie przywrócić' : undefined)
  j.entries.push({ id, at: new Date().toISOString(), file: r.file, print: r.print, broker: r.broker, accounts: r.accounts, added: w.added, same: r.same, ...(noUndo ? { noUndo } : { changes }) })
  await setMeta(JOURNAL_KEY, trim(j))
}

/** Stan „sprzed” tylko dla ostatnich importów; lista ma ograniczoną długość. */
export function trim(j: Journal): Journal {
  const entries = j.entries.slice(-JOURNAL_MAX)
  let kept = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (!e.changes) continue
    if (++kept > UNDO_KEPT) entries[i] = (({ changes: _c, ...rest }) => ({ ...rest, noUndo: 'starszy import – stan sprzed nie jest już przechowywany' }))(e)
  }
  return { seq: j.seq, entries }
}
