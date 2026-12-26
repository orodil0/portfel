/**
 * Odtworzenie kopii z próbą na odizolowanych danych (audyt #20).
 * Kolejność: kontrola pliku → zapis do tymczasowej bazy → przeliczenie modelu na tej bazie → dopiero potem
 * jedna transakcja na aktywnej bazie. Błąd na dowolnym etapie próby nie dotyka aktywnej bazy ani ustawień;
 * baza tymczasowa jest usuwana także po błędzie, a pozostałości po przerwanej próbie – przy następnym uruchomieniu.
 */
import Dexie from 'dexie'
import { CACHE_KEYS, KEEP_IF_ABSENT, KEEP_SETTINGS_IF_ABSENT, SETTINGS_KEYS, TABLES, checkBackup, type BackupCheck } from './core/backup'
import { setAssetNames } from './core/assetId'
import { setPaperNames } from './core/paperId'
import { SPLITS_KEY, paperNames, quoteSymbols, type SymbolSplits } from './core/symbolSplit'
import { setQuoteSymbols } from './feedData'
import { PortfelDB, db, importAll, writeBackup, type RestoreOptions } from './db'
import { buildModel } from './model'

export const TRIAL_PREFIX = 'portfel-proba-'
/** Pozostałość po przerwanej próbie usuwamy dopiero po tym czasie – młodsza baza może należeć do próby trwającej w innej karcie. */
export const TRIAL_STALE_MS = 10 * 60_000

export interface TrialResult {
  /** Liczba operacji i pozycji, które model policzył na danych próbnych. */
  tx: number; holdings: number
  /**
   * Uwagi, które NIE są wadą pliku: brak kursów walut (np. bez połączenia) albo pozycje bez ceny.
   * Odtworzenie jest dozwolone; wyceny uzupełnią się po pobraniu danych.
   */
  notes: string[]
}

/** Kopia przeszła kontrolę pól, ale nie dała się odtworzyć albo przeliczyć na danych próbnych. Aktywna baza bez zmian. */
export class RestoreTrialError extends Error {
  constructor(public stage: 'zapis próbny' | 'przeliczenie', cause: unknown) {
    super(`Kopia nie przeszła próby na osobnych danych (${stage}): ${String((cause as any)?.message ?? cause)}.`)
    this.name = 'RestoreTrialError'
  }
}

const trialName = () => `${TRIAL_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const trialAge = (name: string, now: number) => now - Number(name.slice(TRIAL_PREFIX.length).split('-')[0])

/** Usuwa bazy tymczasowe po przerwanych próbach (zamknięta karta, awaria). Zwraca liczbę usuniętych. */
export async function cleanupTrials(now = Date.now(), staleMs = TRIAL_STALE_MS): Promise<number> {
  let n = 0
  try {
    for (const name of await Dexie.getDatabaseNames()) {
      if (!name.startsWith(TRIAL_PREFIX)) continue
      const age = trialAge(name, now)
      if (Number.isFinite(age) && age < staleMs) continue
      try { await Dexie.delete(name); n++ } catch { /* zajęta przez inną kartę – usunie ją następne uruchomienie */ }
    }
  } catch { /* przeglądarka bez listy baz: nie ma czego sprzątać po nazwie */ }
  return n
}

const isCache = (k: string) => CACHE_KEYS.some(c => (c.endsWith(':') ? k.startsWith(c) : k === c))

/**
 * Próbne odtworzenie: w bazie tymczasowej powstaje dokładnie ten stan, który dałby zapis do aktywnej bazy
 * (z wyborami użytkownika dla starszych kopii), a model jest przeliczany na niej. Rzuca błąd kontroli pliku
 * albo RestoreTrialError; w obu przypadkach aktywna baza jest nietknięta, a baza tymczasowa usunięta.
 */
export async function trialRestore(d: unknown, opt: RestoreOptions = {}, source: PortfelDB = db): Promise<TrialResult & { check: BackupCheck }> {
  const check = checkBackup(d)
  const f = d as Record<string, any>
  await cleanupTrials()
  const temp = new PortfelDB(trialName())
  try {
    try {
      // to, co po odtworzeniu ZOSTAJE z urządzenia: sekcje nieobecne w starszej kopii, ustawienia przy kopii v1, pamięć kursów
      for (const t of check.missing) if (opt.missing === 'keep' || KEEP_IF_ABSENT.includes(t)) await (temp as any)[t].bulkPut(await (source as any)[t].toArray())
      const local = await source.meta.toArray()
      const keep = local.filter(m => (isCache(m.key) && !m.key.startsWith('feed:')) || (!check.settings && SETTINGS_KEYS.includes(m.key)) || (KEEP_SETTINGS_IF_ABSENT.includes(m.key) && !(m.key in (check.settings ?? {}))))
      if (keep.length) await temp.meta.bulkPut(keep)
      await writeBackup(temp, check, f, opt)
      // odczyt zwrotny: w bazie próbnej jest tyle wierszy, ile w pliku
      for (const t of TABLES) {
        if (check.missing.includes(t)) continue
        const n = await (temp as any)[t].count()
        if (n !== f[t].length) throw new Error(`sekcja „${t}”: w pliku ${f[t].length} wierszy, po zapisie ${n}`)
      }
    } catch (e) { throw new RestoreTrialError('zapis próbny', e) }
    try {
      const m = await buildModel(temp)
      const notes: string[] = []
      for (const u of m.unpriced) notes.push(`Rachunek ${u.label}: ${u.reason}. Wycena w złotych pojawi się po pobraniu kursów.`)
      if (m.fxErrors.length && !m.unpriced.length) notes.push(`Nie udało się pobrać części kursów walut (${m.fxErrors[0]}). Wyniki będą przybliżone do czasu połączenia.`)
      const noPrice = m.holdings.filter(h => h.value === null).length
      if (noPrice) notes.push(`Pozycje bez ceny: ${noPrice}. Ich wartości nie będzie w sumie, dopóki nie pojawi się notowanie albo cena ręczna.`)
      return { check, tx: m.tx.length, holdings: m.holdings.length, notes }
    } catch (e) { throw new RestoreTrialError('przeliczenie', e) }
  } finally {
    temp.close()
    try { await Dexie.delete(temp.name) } catch { /* zostanie usunięta przez cleanupTrials */ }
    // nazwy aktywów i wydzielonych walorów są wspólne dla całej aplikacji – po próbie wracają do stanu aktywnej bazy
    try {
      setAssetNames(await source.snapshots.toArray())
      const splits = ((await source.meta.get(SPLITS_KEY))?.value ?? {}) as SymbolSplits
      setPaperNames(paperNames(splits)); setQuoteSymbols(quoteSymbols(splits))
    } catch { /* baza aktywna niedostępna: nazwy odświeży następne przeliczenie */ }
  }
}

/** Przywrócenie kopii z interfejsu: próba na osobnych danych, a po jej powodzeniu atomowy zapis do aktywnej bazy. */
export async function restoreBackup(d: unknown, opt: RestoreOptions = {}): Promise<TrialResult & { check: BackupCheck }> {
  const trial = await trialRestore(d, opt)
  await importAll(d, opt)
  return trial
}
