/**
 * Dane modułu: osobna baza IndexedDB, niezależna od bazy aplikacji. Aplikacja przechowuje wpisy bez ich czytania.
 * Baza powstaje dopiero przy pierwszym użyciu przez moduł – bez modułu nie istnieje.
 */
import Dexie, { type Table } from 'dexie'
import type { HostStorage } from './api-v1'

export const EXT_DB = 'portfel-premium'
interface Row { module: string; key: string; value: unknown }

let handle: (Dexie & { kv: Table<Row, [string, string]> }) | null = null
function open() {
  if (!handle) {
    const d = new Dexie(EXT_DB) as Dexie & { kv: Table<Row, [string, string]> }
    d.version(1).stores({ kv: '[module+key], module' })
    handle = d
  }
  return handle
}

const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || v === '') throw new TypeError(`${what} musi być niepustym tekstem.`); return v }
/** Wartość w postaci, która przetrwa kopię zapasową (JSON); rzuca błąd dla wartości, których nie da się tak zapisać. */
function plain(value: unknown): unknown {
  const s = JSON.stringify(value)
  if (s === undefined) throw new TypeError('Wartość musi dać się zapisać jako JSON.')
  return JSON.parse(s)
}

/** Magazyn jednego modułu: klucze innych modułów są niewidoczne. */
export function moduleStorage(module: string): HostStorage {
  text(module, 'Identyfikator modułu')
  return {
    async get<T = unknown>(key: string) { return (await open().kv.get([module, text(key, 'Klucz')]))?.value as T | undefined },
    async set(key, value) { await open().kv.put({ module, key: text(key, 'Klucz'), value: plain(value) }) },
    async delete(key) { await open().kv.delete([module, text(key, 'Klucz')]) },
    async keys() { return (await open().kv.where('module').equals(module).toArray()).map(r => r.key).sort() },
  }
}

/** Dane modułów w kopii zapasowej: identyfikator modułu → klucz → wartość. */
export type ExtData = Record<string, Record<string, unknown>>

/** Wszystkie dane modułów – do sekcji w kopii zapasowej (aplikacja nie interpretuje wartości). Bez bazy modułów: pusty obiekt, baza nie powstaje. */
export async function exportExtStorage(): Promise<ExtData> {
  if (!handle && !(await Dexie.exists(EXT_DB))) return {}
  const out: ExtData = {}
  for (const r of await open().kv.toArray()) (out[r.module] ??= {})[r.key] = r.value
  return out
}

/** Zastępuje dane modułów zawartością sekcji z kopii zapasowej, w jednej transakcji. */
export async function importExtStorage(data: ExtData) {
  const rows: Row[] = Object.entries(data).flatMap(([module, kv]) => Object.entries(kv).map(([key, value]) => ({ module, key, value: plain(value) })))
  const d = open()
  await d.transaction('rw', d.kv, async () => { await d.kv.clear(); await d.kv.bulkPut(rows) })
}

/** Usuwa bazę modułów (odinstalowanie modułu albo usunięcie wszystkich danych). */
export async function wipeExtStorage() {
  handle?.close(); handle = null
  await Dexie.delete(EXT_DB)
}
