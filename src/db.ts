import Dexie, { type Table } from 'dexie'
import { journalFor } from './core/importJournal'
import { keepImports, type Instruments } from './core/instruments'
import { BACKUP_VERSION, JOURNAL_SECTION, INSTRUMENTS_SECTION, ANSWERS_SECTION, SPLITS_SECTION, KEEP_IF_ABSENT, KEEP_SETTINGS_IF_ABSENT, SETTINGS_KEYS, TABLES, checkBackup, type BackupCheck, type TableName } from './core/backup'
import { backupStatus, digestOf, type BackupMark, type BackupStatus, type DataPrint, type PersistState } from './core/backupState'
import { matchesPending, type PendingBackup } from './core/backupSave'
import { exportExtStorage, importExtStorage, wipeExtStorage, type ExtData } from './ext/storage'
import type { Account, ImportIssue, Loss, Valuation, Price, Snapshot, Tx, XtbCash, XtbClosed, XtbLot } from './core/types'
import type { WealthItem } from './core/wealth'

/** Wszystkie dane leżą wyłącznie w IndexedDB tej przeglądarki. */
export interface RawXtb { key: string; account: string; kind: 'closed' | 'cash' | 'lot'; asOf: string; data: XtbClosed | XtbCash | XtbLot }
export interface Meta { key: string; value: any }

export class PortfelDB extends Dexie {
  tx!: Table<Tx, number>
  accounts!: Table<Account, string>
  raw!: Table<RawXtb, string>
  snapshots!: Table<Snapshot, string>
  prices!: Table<Price, string>
  losses!: Table<Loss, number>
  meta!: Table<Meta, string>
  issues!: Table<ImportIssue, number>
  valuations!: Table<Valuation, [string, string]>
  /** Majątek poza rachunkami inwestycyjnymi (oszczędności; dalej kredyty i nieruchomości). Model i silnik podatkowy tej tabeli nie czytają. */
  wealth!: Table<WealthItem, string>
  constructor(name = 'portfel') {
    super(name)
    this.version(1).stores({
      tx: '++id, account, date, type, symbol, source, &extId',
      accounts: 'key',
      raw: 'key, account, kind',
      snapshots: 'account',
      prices: 'symbol',
      losses: 'year',
      meta: 'key',
    })
    this.version(2).stores({ issues: '++id, &key, status, account', valuations: '[account+date], account' })
    this.version(3).stores({ wealth: 'id, kind' })
  }
}
export const db = new PortfelDB()

export async function getMeta<T>(key: string, def: T): Promise<T> {
  return ((await db.meta.get(key))?.value as T) ?? def
}
export const setMeta = (key: string, value: unknown) => db.meta.put({ key, value })

/**
 * #310: zmiana ustawienia-mapy albo listy – odczyt i zapis w jednej transakcji, więc zapis z drugiej karty nie ginie.
 * `change` nie może na nic czekać (czekanie na sieć kończy transakcję).
 */
export const updateMeta = <T>(key: string, def: T, change: (cur: T) => T) => db.transaction('rw', db.meta, async () => {
  await setMeta(key, change(await getMeta<T>(key, def)))
})
/** Jeden wpis mapy; `undefined` usuwa. */
export const setMetaEntry = (key: string, entry: string, value: unknown) => updateMeta<Record<string, unknown>>(key, {}, cur => {
  const next = { ...cur }
  if (value === undefined) delete next[entry]; else next[entry] = value
  return next
})
/** Dopisanie do listy bez powtórzeń. */
export const addMetaItem = (key: string, item: string) => updateMeta<string[]>(key, [], cur => [...new Set([...cur, item])])

/** Kopia zapasowa / przeniesienie na inne urządzenie (v2: dane + ustawienia wpływające na wyniki). */
/** `ext` – dane modułu dodatkowego (osobna baza), odczytane przez wywołującego; sekcja trafia do kopii tylko wtedy, gdy coś w niej jest. */
export async function exportAll(ext?: ExtData) {
  ext ??= await exportExtStorage()
  const settings: Record<string, unknown> = {}
  for (const m of await db.meta.bulkGet(SETTINGS_KEYS)) if (m && m.value !== undefined) settings[m.key] = m.value
  const journal = await db.meta.get(JOURNAL_SECTION), instruments = await db.meta.get(INSTRUMENTS_SECTION), answers = await db.meta.get(ANSWERS_SECTION)
  const splits = await db.meta.get(SPLITS_SECTION)
  return { app: 'portfel', version: BACKUP_VERSION, exportedAt: new Date().toISOString(), settings,
    tx: await db.tx.toArray(), accounts: await db.accounts.toArray(), raw: await db.raw.toArray(),
    snapshots: await db.snapshots.toArray(), prices: await db.prices.toArray(), losses: await db.losses.toArray(), issues: await db.issues.toArray(), valuations: await db.valuations.toArray(), wealth: await db.wealth.toArray(),
    ...(Object.keys(ext).length ? { ext } : {}),
    // dziennik importów: osobna sekcja (starsza wersja aplikacji ją pomija); tylko gdy istnieje – kopia bez importów wygląda jak dotąd
    ...(journal ? { [JOURNAL_SECTION]: journal.value } : {}),
    ...(instruments ? { [INSTRUMENTS_SECTION]: instruments.value } : {}),
    ...(answers ? { [ANSWERS_SECTION]: answers.value } : {}),
    // #68: decyzje o rozdziale walorów – tylko gdy są; kopia bez rozdziału wygląda jak dotąd
    ...(splits && Object.keys(splits.value ?? {}).length ? { [SPLITS_SECTION]: splits.value } : {}) }
}

/** Źródło cen pobieranych automatycznie z pliku notowań – odtwarzalne z sieci, więc poza odciskiem danych. */
export const FEED_PRICE_SOURCE = 'notowania'
/**
 * A05: bieżący odcisk danych – wszystko, co wchodzi do kopii i czego nie da się odtworzyć z sieci: operacje, rachunki, stany, straty,
 * ustawienia oraz (#135) ceny wpisane ręcznie lub z raportów, rejestr problemów, dzienne wyceny z raportów i lista zaimportowanych danych źródłowych.
 * Ceny z pliku notowań i pamięci podręczne są poza odciskiem: ich odświeżenie nie czyni kopii nieaktualną.
 * Dane źródłowe importu wchodzą z TREŚCIĄ wierszy, nie tylko z kluczami: zmiana kwoty pod tym samym kluczem (nowszy plik, częściowe
 * przywrócenie) też czyni kopię nieaktualną (#135, weryfikacja f73a015).
 */
export async function dataPrint(ext?: ExtData): Promise<DataPrint & { ids: number[]; wealth: number }> {
  ext ??= await exportExtStorage()
  const [tx, accounts, snapshots, losses, settings, prices, issues, valuations, raw, wealth] = await Promise.all([db.tx.toArray(), db.accounts.toArray(), db.snapshots.toArray(), db.losses.toArray(), db.meta.bulkGet(SETTINGS_KEYS),
    db.prices.toArray(), db.issues.toArray(), db.valuations.toArray(), db.raw.toArray(), db.wealth.toArray()])
  const instruments = await db.meta.get(INSTRUMENTS_SECTION), answers = await db.meta.get(ANSWERS_SECTION)
  const ids = tx.map(t => t.id!)
  const kept = prices.filter(p => p.source !== FEED_PRICE_SOURCE)
  const parts: unknown[] = [tx, accounts, snapshots, losses, settings.filter(Boolean)]
  // dodatkowe sekcje wchodzą do skrótu tylko wtedy, gdy coś w nich jest – znacznik kopii sprzed tej zmiany pozostaje zgodny dla danych bez nich
  if (kept.length || issues.length || valuations.length || raw.length) parts.push({ prices: kept, issues, valuations, raw })
  // majątek (oszczędności) tak samo: osobna część skrótu tylko wtedy, gdy są wpisy
  if (wealth.length) parts.push({ wealth })
  // spis walorów: nie da się go odtworzyć (ISIN sprzedanych walorów), więc jego zmiana też czyni kopię nieaktualną
  if (instruments) parts.push({ instruments: instruments.value })
  if (answers) parts.push({ answers: answers.value })
  // #68: rozdział walorów zmienia partie i podatek – jego zapis albo cofnięcie czyni kopię nieaktualną
  const splits = (await db.meta.get(SPLITS_SECTION))?.value
  if (splits && Object.keys(splits).length) parts.push({ splits })
  // dane modułu dodatkowego (osobna baza): zmiana w nich też czyni kopię nieaktualną; bez modułu skrót się nie zmienia
  if (Object.keys(ext).length) parts.push({ ext })
  return { digest: digestOf(parts), ids, wealth: wealth.length, maxTxId: ids.reduce((m, i) => Math.max(m, i), 0),
    counts: { tx: tx.length, accounts: accounts.length, snapshots: snapshots.length, losses: losses.length } }
}
/** A05: zapamiętuje, że kopia danych w obecnym stanie istnieje (po eksporcie albo po przywróceniu z pliku). */
export async function markBackup(at = new Date().toISOString()) {
  const { ids: _ids, wealth: _wealth, ...print } = await dataPrint()
  const mark: BackupMark = { at, ...print }
  await db.meta.bulkPut([{ key: 'lastBackup', value: mark }, { key: 'backupSnooze', value: null }])
  return mark
}
/** #135: eksport i odcisk z tej samej chwili (jedna transakcja odczytu) – znacznik kopii opisuje dokładnie wyeksportowane dane. */
export async function exportWithMark(): Promise<{ data: Awaited<ReturnType<typeof exportAll>>; text: string; mark: BackupMark }> {
  // dane modułu leżą w innej bazie – czytamy je przed transakcją i ten sam odczyt trafia do pliku i do odcisku
  const ext = await exportExtStorage()
  return db.transaction('r', db.tables, async () => {
    const data = await exportAll(ext)
    const { ids: _ids, wealth: _wealth, ...print } = await dataPrint(ext)
    return { data, text: JSON.stringify(data), mark: { at: data.exportedAt, ...print } }
  })
}
/** Potwierdzony zapis kopii: dopiero teraz zmienia się data ostatniej kopii; oczekująca kopia przestaje czekać. */
export async function confirmBackup(mark: BackupMark) {
  await db.meta.bulkPut([{ key: 'lastBackup', value: mark }, { key: 'backupSnooze', value: null }, { key: 'backupPending', value: null }])
}
/** Wynik nieznany: zapamiętujemy, który plik czeka na wskazanie. Daty kopii, przypomnienia i uprawnień to nie zmienia. */
export async function holdBackup(p: PendingBackup) { await setMeta('backupPending', p) }
/** Użytkownik wskazał zapisany plik: zgodny z oczekującą kopią potwierdza ją; inny niczego nie zmienia. */
export async function verifyBackupFile(text: string): Promise<'confirmed' | 'mismatch' | 'none'> {
  const p = await getMeta<PendingBackup | null>('backupPending', null)
  if (!p) return 'none'
  if (!matchesPending(p, text)) return 'mismatch'
  await confirmBackup(p.mark)
  return 'confirmed'
}
/** Czy istnieje potwierdzona kopia zgodna z bieżącymi danymi (warunek zmian nieodwracalnych bez kopii, np. nadania identyfikatorów). */
export async function backupCurrent(): Promise<boolean> {
  const [mark, print] = await Promise.all([getMeta<BackupMark | null>('lastBackup', null), dataPrint()])
  return !!mark && mark.digest === print.digest
}
export async function getBackupStatus(today = new Date()): Promise<BackupStatus & { at: string | null }> {
  const [mark, snooze, print] = await Promise.all([getMeta<BackupMark | null>('lastBackup', null), getMeta<string | null>('backupSnooze', null), dataPrint()])
  const upTo = mark ? print.ids.filter(i => i <= mark.maxTxId).length : 0
  const st = backupStatus(mark, print, upTo, today, snooze)
  // same oszczędności (bez rachunków i operacji) to też dane do zabezpieczenia: pierwsza kopia jest przypominana jak przy rachunkach
  if (!st.hasData && print.wealth > 0) { st.hasData = true; if (st.never) { st.changed = true; st.changes = print.wealth; st.remind = !(snooze && today.toISOString() < snooze) } }
  return { ...st, at: mark?.at ?? null }
}
/** Jak długo wynik stanu kopii służy kolejnym pytającym o ten sam stan danych. */
export const STATUS_SHARE_MS = 2000
let sharedStatus: { dep: unknown; mark: unknown; at: number; p: ReturnType<typeof getBackupStatus> } | null = null
/**
 * Stan kopii liczony raz dla wszystkich miejsc, które pytają o ten sam stan danych (`dep` – ten sam model, `mark` – ten sam znacznik kopii).
 * Odcisk danych czyta i serializuje wszystkie tabele (przy 10 tys. operacji setki ms), a przypomnienie i karta kopii pytają jednocześnie.
 */
export function sharedBackupStatus(dep: unknown, mark: unknown, now = Date.now()) {
  if (sharedStatus && sharedStatus.dep === dep && sharedStatus.mark === mark && now - sharedStatus.at < STATUS_SHARE_MS) return sharedStatus.p
  const p = getBackupStatus()
  sharedStatus = { dep, mark, at: now, p }
  p.catch(() => { if (sharedStatus?.p === p) sharedStatus = null })
  return p
}
/** A04: prosi przeglądarkę o trwałe przechowywanie danych (bez tego może je usunąć przy braku miejsca). `ask` = false tylko odczytuje stan. */
export async function persistStorage(ask = true): Promise<PersistState> {
  const st = typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!st?.persisted || !st.persist) return 'unsupported'
  try { return (await st.persisted()) || (ask && await st.persist()) ? 'granted' : 'denied' } catch { return 'denied' }
}

/** Liczba wierszy na tym urządzeniu w każdej tabeli kopii (do podglądu przed przywróceniem). */
export async function localCounts() {
  const out = {} as Record<TableName, number>
  for (const t of TABLES) out[t] = await (db as any)[t].count()
  return out
}

export interface RestoreOptions {
  /** Kopia v1 nie ma ustawień: zostawić te z urządzenia albo wrócić do domyślnych. Zawsze z oznaczeniem „do sprawdzenia”. */
  v1Settings?: 'keep' | 'defaults'
  /** Sekcja nieobecna w pliku (starsza kopia): wyczyścić ją na urządzeniu czy zostawić lokalne wiersze. */
  missing?: 'clear' | 'keep'
}

/** Zapis kopii do wskazanej bazy w JEDNEJ transakcji (dane i ustawienia) – ta sama reguła dla bazy aktywnej i próbnej. */
export async function writeBackup(target: PortfelDB, chk: BackupCheck, f: Record<string, any>, opt: RestoreOptions = {}) {
  const tables = TABLES.map(t => (target as any)[t] as Table<any, any>)
  await target.transaction('rw', [...tables, target.meta], async () => {
    for (const t of TABLES) {
      const absent = chk.missing.includes(t)
      if (absent && (opt.missing === 'keep' || KEEP_IF_ABSENT.includes(t))) continue
      await (target as any)[t].clear()
      if (!absent) await ((target as any)[t] as Table<any, any>).bulkPut(f[t])
    }
    // dziennik importów: z kopii, jeśli go ma; inaczej zostają tylko pozycje, na które wskazują przywrócone operacje
    if (chk.journal) await target.meta.put({ key: JOURNAL_SECTION, value: f[JOURNAL_SECTION] })
    else if (!chk.missing.includes('tx')) {
      const cur = (await target.meta.get(JOURNAL_SECTION))?.value
      const kept = cur ? journalFor({ seq: 0, entries: [], ...cur }, f.tx) : null
      if (kept?.entries.length) await target.meta.put({ key: JOURNAL_SECTION, value: kept }); else await target.meta.delete(JOURNAL_SECTION)
    }
    // spis walorów: z kopii, inaczej zostaje ten z urządzenia; bez spisu albo bez dziennika w kopii zostają tylko potwierdzenia
    // importów, na które wskazuje przywrócony stan
    if (!chk.missing.includes('tx')) {
      const reg = (chk.instruments ? f[INSTRUMENTS_SECTION] : (await target.meta.get(INSTRUMENTS_SECTION))?.value) as Instruments | undefined
      let kept = reg ?? {}
      if (!chk.instruments || !chk.journal) {
        const used = new Set<string>((f.tx as { imports?: unknown }[]).flatMap(t => (Array.isArray(t.imports) ? t.imports : [])))
        const journal = (await target.meta.get(JOURNAL_SECTION))?.value as { entries?: { id: string }[] } | undefined
        for (const e of journal?.entries ?? []) used.add(e.id)
        kept = keepImports(kept, id => used.has(id))
      }
      if (Object.keys(kept).length) await target.meta.put({ key: INSTRUMENTS_SECTION, value: kept }); else await target.meta.delete(INSTRUMENTS_SECTION)
    }
    // odpowiedzi o numerach ISIN: z kopii, a kopia bez nich zostawia te z urządzenia
    if (chk.answers) await target.meta.put({ key: ANSWERS_SECTION, value: f[ANSWERS_SECTION] })
    // #68: rozdział walorów opisuje operacje z kopii – kopia bez niego (starsza albo zrobiona przed rozdziałem) przywraca stan bez rozdziału
    if (chk.splits) await target.meta.put({ key: SPLITS_SECTION, value: f[SPLITS_SECTION] }); else await target.meta.delete(SPLITS_SECTION)
    if (chk.settings) {
      await target.meta.bulkDelete(SETTINGS_KEYS.filter(k => !(KEEP_SETTINGS_IF_ABSENT.includes(k) && !(k in chk.settings!))))
      await target.meta.bulkPut(Object.entries(chk.settings).map(([key, value]) => ({ key, value })))
    } else {
      // zapamiętane schematy mapowania nie są „ustawieniem domyślnym” – kopia bez nich nie może ich skasować
      if (opt.v1Settings === 'defaults') await target.meta.bulkDelete(SETTINGS_KEYS.filter(k => !KEEP_SETTINGS_IF_ABSENT.includes(k)))
      await target.meta.put({ key: 'settingsUnconfirmed', value: true })
    }
  })
}

/**
 * Przywraca kopię do aktywnej bazy. Najpierw pełna walidacja, potem jedna transakcja na dane i ustawienia – błąd niczego nie zmienia.
 * Interfejs woła `restoreBackup` (src/restore.ts), które przed tym zapisem robi próbne odtworzenie na odizolowanych danych (#20).
 */
export async function importAll(d: unknown, opt: RestoreOptions = {}) {
  const chk = checkBackup(d)
  await writeBackup(db, chk, d as Record<string, any>, opt)
  // dane modułu dodatkowego: sekcja z pliku zastępuje lokalne; plik bez sekcji (kopia sprzed modułu) zostawia je na urządzeniu
  const ext = (d as { ext?: ExtData }).ext
  if (ext) await importExtStorage(ext)
  const keptExt = !ext && Object.keys(await exportExtStorage()).length > 0
  // A05: po przywróceniu dane na urządzeniu są takie jak w pliku – kopia istnieje, z datą jej wykonania
  // (nie dotyczy przywrócenia częściowego: zostawione lokalne sekcje albo ustawienia różnią się od pliku)
  // sekcja niezależna, której plik nie zawiera, została z urządzenia: jeśli ma wiersze, stan urządzenia nie jest już treścią pliku
  const keptLocal = (await Promise.all(chk.missing.filter(t => KEEP_IF_ABSENT.includes(t)).map(t => ((db as any)[t] as Table<any, any>).count()))).some(n => n > 0)
  const keptSettings = !!chk.settings && (await db.meta.bulkGet(KEEP_SETTINGS_IF_ABSENT.filter(k => !(k in chk.settings!)))).some(Boolean)
  if (chk.settings && !keptLocal && !keptSettings && !keptExt && (chk.missing.length === 0 || opt.missing !== 'keep')) await markBackup(chk.exportedAt ?? new Date().toISOString())
  // #135: przywrócenie niepełne (brak sekcji albo ustawień w pliku) – dane na urządzeniu nie odpowiadają już żadnemu jednemu plikowi.
  // Wcześniejsze potwierdzenie kopii przestaje obowiązywać do czasu zapisania pełnej kopii bieżącego stanu, także po przeładowaniu.
  else await db.meta.bulkDelete(['lastBackup', 'backupPending'])
  return chk
}
export async function wipe() { await wipeExtStorage(); await db.delete(); location.reload() }
