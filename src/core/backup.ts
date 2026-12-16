/**
 * Kopia zapasowa – zakres i walidacja (audyt #20, wariant A).
 * Czysta logika bez bazy: co wchodzi do kopii, jak sprawdzić plik przed zapisem.
 */

export const BACKUP_VERSION = 2

/** Tabele danych w kopii. `tx` i `accounts` są wymagane, reszta mogła nie istnieć w starszych kopiach. */
export const TABLES = ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations'] as const
export type TableName = typeof TABLES[number]
const REQUIRED: TableName[] = ['tx', 'accounts']

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const mapOf = (check: (v: unknown) => boolean) => (v: unknown) => isObj(v) && Object.values(v).every(x => x === null || check(x))

/**
 * Ustawienia użytkownika wpływające na wyniki – jawna lista (wchodzi do kopii v2).
 * Nowy klucz ustawień trzeba świadomie dopisać tutaj albo do CACHE/LOCAL (pilnuje test).
 */
export const SETTINGS: Record<string, (v: unknown) => boolean> = {
  pitRate: v => typeof v === 'number' && v >= 0 && v <= 1,
  jdg: v => typeof v === 'boolean',
  okiOverrides: mapOf(x => typeof x === 'string'),
  classOverrides: mapOf(isObj),
  fxFallback: mapOf(x => typeof x === 'number' && x > 0),
  /** Znacznik „ustawienia nie pochodzą z kopii – do sprawdzenia”; przenosi się z kopią, żeby nie zginął. */
  settingsUnconfirmed: v => typeof v === 'boolean',
}
export const SETTINGS_KEYS = Object.keys(SETTINGS)
/** Pamięć podręczna – odtwarzalna z sieci, poza kopią. Klucze z prefiksem kończą się dwukropkiem. */
export const CACHE_KEYS = ['fx', 'feedIndex', 'feed:', 'hicp:']
/** Lokalne zgody i preferencje widoku tego urządzenia – poza kopią. */
export const LOCAL_KEYS = ['accepted', 'bondsApart', 'layout']

export const SETTING_LABEL: Record<string, string> = {
  pitRate: 'stawka podatku do IKZE', jdg: 'działalność (JDG)', okiOverrides: 'kwalifikacja OKI',
  classOverrides: 'ręczne klasyfikacje', fxFallback: 'kursy zapasowe', settingsUnconfirmed: 'ustawienia do sprawdzenia',
}

export interface BackupCheck {
  version: 1 | 2
  exportedAt?: string
  counts: Partial<Record<TableName, number>>
  /** Sekcje nieobecne w pliku (≠ pusta lista). */
  missing: TableName[]
  /** Ustawienia z pliku (tylko v2). */
  settings: Record<string, unknown> | null
}

/** Sprawdza cały plik przed jakimkolwiek zapisem. Rzuca błąd z opisem, gdy pliku nie wolno odtworzyć. */
export function checkBackup(d: unknown): BackupCheck {
  if (!isObj(d) || d.app !== 'portfel') throw new Error('To nie jest kopia zapasowa tej aplikacji.')
  const version = d.version ?? 1
  if (version !== 1 && version !== 2) throw new Error(`Nieznana wersja kopii (${String(version)}). Zaktualizuj aplikację i spróbuj ponownie.`)
  const counts: BackupCheck['counts'] = {}, missing: TableName[] = []
  for (const t of TABLES) {
    const s = d[t]
    if (s === undefined) {
      if (REQUIRED.includes(t)) throw new Error(`Uszkodzona kopia: brak sekcji „${t}”.`)
      missing.push(t); continue
    }
    if (!Array.isArray(s) || !s.every(isObj)) throw new Error(`Uszkodzona kopia: sekcja „${t}” ma zły format.`)
    counts[t] = s.length
  }
  for (const [i, x] of (d.tx as Record<string, unknown>[]).entries())
    if (typeof x.account !== 'string' || typeof x.date !== 'string' || typeof x.type !== 'string')
      throw new Error(`Uszkodzona kopia: transakcja nr ${i + 1} bez rachunku, daty lub typu.`)
  let settings: Record<string, unknown> | null = null
  if (version === 2) {
    if (!isObj(d.settings)) throw new Error('Uszkodzona kopia: brak sekcji ustawień.')
    for (const [k, v] of Object.entries(d.settings)) {
      if (!SETTINGS[k]) throw new Error(`Uszkodzona kopia: nieznane ustawienie „${k}”.`)
      if (!SETTINGS[k](v)) throw new Error(`Uszkodzona kopia: ustawienie „${SETTING_LABEL[k] ?? k}” ma złą wartość.`)
    }
    settings = d.settings
  }
  return { version, exportedAt: typeof d.exportedAt === 'string' ? d.exportedAt : undefined, counts, missing, settings }
}

/** Czy klucz meta jest sklasyfikowany (ustawienie, pamięć podręczna albo lokalny). */
export function knownMetaKey(k: string) {
  return SETTINGS_KEYS.includes(k) || LOCAL_KEYS.includes(k) || CACHE_KEYS.some(c => c.endsWith(':') ? k.startsWith(c) : k === c)
}
