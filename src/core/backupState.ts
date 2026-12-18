/**
 * A05: stan kopii zapasowej – kiedy była ostatnia, ile zmieniło się od tego czasu i czy już pora przypomnieć.
 * A04: opis stanu trwałego przechowywania. Czyste funkcje; odczyt bazy i przeglądarki jest w db.ts.
 */
export const BACKUP_TABLES = ['tx', 'accounts', 'snapshots', 'losses'] as const
export type BackupTable = (typeof BACKUP_TABLES)[number]
/** Odcisk danych w chwili wykonania kopii (meta 'lastBackup', tylko na tym urządzeniu). */
export interface BackupMark { at: string; digest: string; counts: Record<BackupTable, number>; maxTxId: number }
/** Bieżący odcisk danych; `txUpToMark` = ile operacji o identyfikatorze nie większym niż `maxTxId` z kopii nadal istnieje. */
export interface DataPrint { digest: string; counts: Record<BackupTable, number>; maxTxId: number }

/** Skrót treści (FNV-1a, 32 bity) – wystarczy do pytania „czy coś się zmieniło od kopii”, nie służy do zabezpieczeń. */
export function digestOf(value: unknown): string {
  const s = JSON.stringify(value)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export const REMIND_AFTER_DAYS = 30
export const REMIND_AFTER_CHANGES = 25
export const SNOOZE_DAYS = 7

export interface BackupStatus {
  /** Są dane do zabezpieczenia. */
  hasData: boolean
  never: boolean
  /** Pełne dni od ostatniej kopii (null, gdy jej nie było). */
  days: number | null
  changed: boolean
  /** Dodane i usunięte wpisy od kopii; sama poprawka istniejących wpisów liczy się jako 1. */
  changes: number
  remind: boolean
}

const dayMs = 86_400_000
export function backupStatus(mark: BackupMark | null, now: DataPrint, txUpToMark: number, today = new Date(), snoozeUntil: string | null = null): BackupStatus {
  const hasData = BACKUP_TABLES.some(t => now.counts[t] > 0)
  const snoozed = !!snoozeUntil && today.toISOString() < snoozeUntil
  if (!mark) return { hasData, never: true, days: null, changed: hasData, changes: BACKUP_TABLES.reduce((s, t) => s + now.counts[t], 0), remind: hasData && !snoozed }
  const changed = mark.digest !== now.digest
  const added = now.counts.tx - txUpToMark, removed = Math.max(0, mark.counts.tx - txUpToMark)
  const other = (['accounts', 'snapshots', 'losses'] as const).reduce((s, t) => s + Math.abs(now.counts[t] - mark.counts[t]), 0)
  const changes = changed ? Math.max(1, added + removed + other) : 0
  const days = Math.max(0, Math.floor((today.getTime() - new Date(mark.at).getTime()) / dayMs))
  return { hasData, never: false, days, changed, changes, remind: changed && !snoozed && (days >= REMIND_AFTER_DAYS || changes >= REMIND_AFTER_CHANGES) }
}

/** „1 zmiana”, „3 zmiany”, „25 zmian”. */
export const changesPl = (n: number) => `${n} ${n === 1 ? 'zmiana' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'zmiany' : 'zmian'}`
export const daysPl = (n: number) => n === 0 ? 'dzisiaj' : n === 1 ? 'wczoraj' : `${n} dni temu`

/** A04: stan trwałego przechowywania w przeglądarce. */
export type PersistState = 'granted' | 'denied' | 'unsupported'
export const PERSIST_PL: Record<PersistState, string> = {
  granted: 'Trwałe przechowywanie: włączone. Przeglądarka nie usunie danych sama, gdy zabraknie miejsca.',
  denied: 'Trwałe przechowywanie: przeglądarka nie wyraziła zgody. Dane mogą zostać usunięte przy braku miejsca albo po dłuższym nieużywaniu strony – zainstaluj aplikację na ekranie początkowym i rób kopie.',
  unsupported: 'Trwałe przechowywanie: ta przeglądarka go nie obsługuje. Jedynym zabezpieczeniem danych jest kopia zapasowa.',
}
