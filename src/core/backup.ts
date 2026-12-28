/**
 * Kopia zapasowa – zakres i walidacja (audyt #20, wariant A).
 * Czysta logika bez bazy: co wchodzi do kopii, jak sprawdzić plik przed zapisem.
 */

import { validConfirmation, validEntry } from './capital'
import { editProblems, splitCash, txProblems } from './validate'
import { lossProblems } from './losses'
import { validUndone } from './undone'
import { wealthProblems } from './wealth'
import { JOURNAL_KEY, validJournal } from './importJournal'
import { INSTRUMENTS_KEY, instrumentFacts, validInstruments, type Instruments } from './instruments'
import { symbolConflicts } from './identity'
import { ledger, reports } from './ledger'
import { SPLITS_KEY, collisionText, collisions, uncertainEntries, uncertainText, partOf, splitFacts, validBasis, validSplits, type SymbolSplits } from './symbolSplit'
import { ANSWERS_KEY, separatedIsins, validAnswers, type IsinAnswers } from './isinQuestions'
import type { Snapshot, Tx } from './types'

export const BACKUP_VERSION = 2

/** Tabele danych w kopii. `tx` i `accounts` są wymagane, reszta mogła nie istnieć w starszych kopiach. */
export const TABLES = ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations', 'wealth'] as const
export type TableName = typeof TABLES[number]
/**
 * Sekcje niezależne od operacji i rachunków: gdy starsza kopia ich nie zawiera, wiersze z urządzenia zawsze zostają
 * (przywrócenie kopii sprzed majątku netto nie kasuje wpisanych oszczędności). Pusta lista w pliku nadal czyści sekcję.
 */
export const KEEP_IF_ABSENT: readonly TableName[] = ['wealth']
const REQUIRED: TableName[] = ['tx', 'accounts']

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const mapOf = (check: (v: unknown) => boolean) => (v: unknown) => isObj(v) && Object.values(v).every(x => x === null || check(x))

/** Schemat ręcznego mapowania na tyle poprawny, żeby kreator mógł go użyć. */
// dokładnie jeden z kluczy: przy obu kreator pokazywałby kolumnę, a konwersja brała stałą
const validSource = (s: unknown) => isObj(s) && ('col' in s) !== ('value' in s)
  && ('col' in s ? Number.isInteger(s.col) && (s.col as number) >= 0 : typeof s.value === 'string')
const validMapping = (x: unknown) => isObj(x) && typeof x.at === 'string' && isObj(x.mapping) && typeof x.mapping.sheet === 'string'
  && typeof x.mapping.header === 'number' && isObj(x.mapping.fields) && Object.values(x.mapping.fields).every(validSource)
  && isObj(x.mapping.types) && Object.values(x.mapping.types).every(t => typeof t === 'string')
/** Ustawienia dodane do kopii później: plik bez nich nie kasuje tego, co jest na urządzeniu. */
export const KEEP_SETTINGS_IF_ABSENT = ['manualMappings']
/**
 * Ustawienia użytkownika wpływające na wyniki – jawna lista (wchodzi do kopii v2).
 * Nowy klucz ustawień trzeba świadomie dopisać tutaj albo do CACHE/LOCAL (pilnuje test).
 */
export const SETTINGS: Record<string, (v: unknown) => boolean> = {
  pitRate: v => typeof v === 'number' && v >= 0 && v <= 1,
  jdg: v => typeof v === 'boolean',
  okiOverrides: mapOf(x => typeof x === 'string'),
  classOverrides: mapOf(isObj),
  /** Źródło dywidend potwierdzone przez użytkownika (symbol → 'PL' | 'zagranica'), #61. */
  dividendSource: mapOf(x => x === 'PL' || x === 'zagranica'),
  /** A13: decyzje „koszt podatkowy” przy opłatach (klucz opłaty → tak/nie). */
  feeCost: mapOf(x => typeof x === 'boolean'),
  fxFallback: mapOf(x => typeof x === 'number' && x > 0),
  /** Koszt zakupu wpisany ręcznie dla pozycji znanych tylko z raportu (klucz rachunek§symbol, zł łącznie). */
  reportCosts: mapOf(x => typeof x === 'number' && x >= 0),
  reportCostBasis: mapOf(validBasis),
  /** #68: cena przypisana do rachunku dla symbolu o sprzecznej tożsamości (rachunek§symbol → cena, waluta, data). */
  accountPrices: mapOf(x => isObj(x) && typeof (x as any).price === 'number' && (x as any).price > 0 && typeof (x as any).currency === 'string' && typeof (x as any).asOf === 'string'),
  /** Ostrzeżenia o możliwym podziale akcji odrzucone przez użytkownika (rachunek§symbol§data). */
  splitDismissed: (x: unknown) => Array.isArray(x) && x.every(k => typeof k === 'string'),
  /** Kursy z notowań oznaczone jako błędne (identyfikator serii§data) – pomijane w wycenie i na wykresach. */
  badQuotes: (x: unknown) => Array.isArray(x) && x.every(k => typeof k === 'string'),
  /** Nagłe skoki kursu potwierdzone jako prawdziwe (identyfikator serii§data). */
  jumpOk: (x: unknown) => Array.isArray(x) && x.every(k => typeof k === 'string'),
  signOk: (x: unknown) => Array.isArray(x) && x.every(k => typeof k === 'string'),
  /** #93: potwierdzone wpłaty i wypłaty na rachunkach z raportów (rachunek → wpisy). */
  capitalFlows: mapOf(x => Array.isArray(x) && x.every(validEntry)),
  /** #93 etap 2: potwierdzona kompletność historii wpłat rachunku z raportów (rachunek → okres, chwila, odcisk wpisów). */
  capitalConfirmed: mapOf(validConfirmation),
  /** #71: rachunek z pliku importu dopisywany do istniejącego rachunku (rachunek z pliku → rachunek docelowy). */
  accountAliases: mapOf(x => typeof x === 'string'),
  /** #71 B: decyzje przy sprzecznym przypisaniu rachunku z pliku (potwierdzone przekierowania i wiersze pominięte jako już zapisane gdzie indziej). */
  importChoices: v => isObj(v) && ['aliasKept', 'skipped'].every(k => Array.isArray((v as any)[k]) && (v as any)[k].every((x: unknown) => typeof x === 'string'))
    // etap 3: wiersze pominięte jako zbieżne z operacją z pliku CSV – pole nieobowiązkowe
    && (v.passed === undefined || (Array.isArray(v.passed) && v.passed.every((x: unknown) => typeof x === 'string'))),
  /** #71: powiązania rachunku z pliku z rachunkiem docelowym – do cofnięcia samego dopisania. */
  importLinks: v => Array.isArray(v) && v.every(x => isObj(x) && typeof (x as any).from === 'string' && typeof (x as any).to === 'string' && typeof (x as any).at === 'string' && Array.isArray((x as any).batches)),
  /** #71: rachunek z pliku → rachunki, z których cofnięto dopisanie (lista; starsza kopia: jeden rachunek jako napis); kolejny import wskazuje zbieżne wpisy, które tam zostały. */
  importUndone: mapOf(validUndone),
  /** Data zakupu wpisana dla pozycji z raportu (rachunek§symbol → RRRR-MM-DD). */
  reportDates: mapOf(x => typeof x === 'string'),
  /** Korekty wpisów z importu XTB (extId → zmienione pola); przetrwają ponowny import. */
  txEdits: mapOf(isObj),
  /** Nazwy kolumn i arkuszy wskazane przez użytkownika przy nieznanym układzie pliku (pole → nagłówki). */
  columnAliases: mapOf(x => Array.isArray(x) && x.every(y => typeof y === 'string')),
  /** Wpłaty na IKE/IKZE/OKI w roku wpisane ręcznie (opakowanie|rok → zł). */
  wrapperPaid: mapOf(x => typeof x === 'number' && x >= 0),
  /** A14: klasyfikacja przelewów przychodzących i zwrotów nadpłaty na IKE/IKZE (klucz operacji → oznaczenie). */
  wrapperFlows: mapOf(x => x === 'wpłata' || x === 'przeniesienie' || x === 'zwrot nadpłaty'),
  /** A06: lata do emerytury – horyzont porównania IKE z IKZE i kalkulatora. */
  retireYears: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 60,
  /** A17: stopa referencyjna NBP do symulacji podatku OKI od 2028 r. (ułamek, 0–0,3). */
  okiRefRate: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 0.3,
  /** Zapamiętane ręczne mapowania plików (src/mapping): układ kolumn → { at, mapping }. */
  manualMappings: v => isObj(v) && Object.values(v).every(validMapping),
  /** Znacznik „ustawienia nie pochodzą z kopii – do sprawdzenia”; przenosi się z kopią, żeby nie zginął. */
  settingsUnconfirmed: v => typeof v === 'boolean',
}
export const SETTINGS_KEYS = Object.keys(SETTINGS)
/**
 * Dziennik importów (etap 4): osobna sekcja kopii, nie ustawienie – starsza wersja aplikacji pomija nieznaną sekcję, a nieznane
 * ustawienie odrzuciłaby całą kopię. W bazie leży w `meta` pod tym samym kluczem.
 */
export const JOURNAL_SECTION = JOURNAL_KEY
/** Spis walorów (etap 5): osobna sekcja z tych samych powodów co dziennik. */
export const INSTRUMENTS_SECTION = INSTRUMENTS_KEY
/** #68: odpowiedzi „ten sam papier / dwa różne” – też osobna sekcja. */
export const ANSWERS_SECTION = ANSWERS_KEY
/**
 * #68 B: decyzje o rozdziale walorów zapisanych pod jednym symbolem – osobna sekcja. Starsza wersja aplikacji ją pominie i pokaże
 * walory znów połączone (ze wstrzymaną ceną, jeśli dane pokazują konflikt).
 */
export const SPLITS_SECTION = SPLITS_KEY
/**
 * Ustawienia, które dawniej dało się zapisać z wartością spoza zakresu (kurs zapasowy 0, stawka podatku ponad 100%). Kopia z taką
 * wartością musi dać się wczytać: wartość spoza zakresu jest pomijana (wraca domyślna), o czym mówi podgląd przywracania.
 * Zwraca poprawioną wartość, `undefined` = pominąć ustawienie, `null` = nie da się naprawić.
 */
const REPAIR: Record<string, (v: unknown) => unknown> = {
  pitRate: v => (typeof v === 'number' ? undefined : null),
  // uszkodzony schemat mapowania odpada sam – nie blokuje reszty kopii
  manualMappings: v => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => validMapping(x))) : undefined),
  fxFallback: v => (isObj(v) && Object.values(v).every(x => x === null || typeof x === 'number') ? Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || (Number.isFinite(x) && (x as number) > 0))) : null),
}
/** Zakresy sprawdzane przy zapisie w formularzach – te same co przy odtwarzaniu kopii. */
export const validPitRate = (v: number) => SETTINGS.pitRate(v)
export const validFxRate = (v: number) => Number.isFinite(v) && v > 0
/** Pamięć podręczna – odtwarzalna z sieci, poza kopią. Klucze z prefiksem kończą się dwukropkiem. */
export const CACHE_KEYS = ['fx', 'feedIndex', 'feed:', 'hicp:', 'quotesRefreshed', 'quotesPending']
/** Lokalne zgody i preferencje widoku tego urządzenia – poza kopią. */
export const LOCAL_KEYS = ['accepted', 'bondsApart', 'layout', 'amountIdUndo', 'lastBackup', 'backupSnooze', 'backupPending', 'backupEncrypt', 'backupEncryptOffer']

export const SETTING_LABEL: Record<string, string> = {
  pitRate: 'stawka podatku do IKZE', jdg: 'działalność (JDG)', okiOverrides: 'kwalifikacja OKI', dividendSource: 'źródło dywidend (kraj)', feeCost: 'opłaty w kosztach podatkowych', wrapperFlows: 'przelewy i zwroty na IKE/IKZE', retireYears: 'lata do emerytury', okiRefRate: 'stopa referencyjna NBP (symulacja OKI)',
  classOverrides: 'ręczne klasyfikacje', fxFallback: 'kursy zapasowe', settingsUnconfirmed: 'ustawienia do sprawdzenia',
  columnAliases: 'mapowanie kolumn importu', manualMappings: 'zapamiętane schematy ręcznego mapowania', reportCosts: 'ręczne koszty pozycji z raportu', reportCostBasis: 'skład pozycji przy ręcznym koszcie', reportDates: 'daty zakupu pozycji z raportu',
  txEdits: 'korekty wpisów z importu', importLinks: 'pliki dopisane do innych rachunków', importUndone: 'cofnięte dopisania plików', accountPrices: 'ceny przypisane do rachunku', splitDismissed: 'odrzucone ostrzeżenia o podziale akcji', badQuotes: 'kursy oznaczone jako błędne', jumpOk: 'potwierdzone nagłe skoki kursu', signOk: 'potwierdzone znaki kwot (wpłaty, wypłaty, opłaty)', capitalFlows: 'wpłaty na rachunki bez historii operacji', capitalConfirmed: 'potwierdzona kompletność wpłat', importChoices: 'decyzje przy imporcie na inny rachunek', accountAliases: 'rachunki z plików dopisywane do istniejących', wrapperPaid: 'ręczne wpłaty IKE/IKZE/OKI',
}

export interface BackupCheck {
  version: 1 | 2
  /** Kopia ma sekcję dziennika importów. */
  journal?: boolean
  /** Kopia ma decyzje o rozdziale walorów (#68). */
  splits?: boolean
  /** Kopia ma spis walorów. */
  instruments?: boolean
  /** Kopia ma odpowiedzi o numerach ISIN. */
  answers?: boolean
  exportedAt?: string
  counts: Partial<Record<TableName, number>>
  /** Sekcje nieobecne w pliku (≠ pusta lista). */
  missing: TableName[]
  /** Ustawienia z pliku (tylko v2); wartości spoza zakresu naprawione wg `repaired`. */
  settings: Record<string, unknown> | null
  /** Ustawienia, których wartość spoza zakresu pominięto przy wczytaniu (opisy dla użytkownika). */
  repaired: string[]
  /** Uwagi o danych w kopii, które nie blokują przywrócenia. */
  warnings: string[]
  /** Korekty wpisów z importu bez odpowiadającej im operacji w tej kopii (osierocone) – zostają, ale nic nie zmieniają do ponownego importu pliku źródłowego. */
  orphanEdits: string[]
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
  // dane modułu dodatkowego: aplikacja ich nie interpretuje, sprawdza tylko kształt (moduł → klucz → wartość)
  if (d.ext !== undefined && !(isObj(d.ext) && Object.values(d.ext).every(isObj))) throw new Error('Uszkodzona kopia: sekcja danych modułu ma zły format.')
  if (d[JOURNAL_SECTION] !== undefined && !validJournal(d[JOURNAL_SECTION])) throw new Error('Uszkodzona kopia: dziennik importów ma zły format.')
  if (d[INSTRUMENTS_SECTION] !== undefined && !validInstruments(d[INSTRUMENTS_SECTION])) throw new Error('Uszkodzona kopia: spis walorów ma zły format.')
  if (d[SPLITS_SECTION] !== undefined && !validSplits(d[SPLITS_SECTION])) throw new Error('Uszkodzona kopia: rozdział walorów pod jednym symbolem ma zły format.')
  if (d[ANSWERS_SECTION] !== undefined && !validAnswers(d[ANSWERS_SECTION])) throw new Error('Uszkodzona kopia: odpowiedzi o numerach ISIN mają zły format.')
  const problems = checkRows(d)
  if (problems.length) throw new Error(`Uszkodzona kopia: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? ` (i ${problems.length - 5} więcej)` : ''}.`)
  let settings: Record<string, unknown> | null = null, orphanEdits: string[] = []
  const repaired: string[] = []
  if (version === 2) {
    if (!isObj(d.settings)) throw new Error('Uszkodzona kopia: brak sekcji ustawień.')
    settings = {}
    for (const [k, v] of Object.entries(d.settings)) {
      if (!Object.hasOwn(SETTINGS, k)) throw new Error(`Uszkodzona kopia: nieznane ustawienie „${k}”.`)
      if (SETTINGS[k](v)) { settings[k] = v; continue }
      const fixed = Object.hasOwn(REPAIR, k) ? REPAIR[k](v) : null
      if (fixed === null || (fixed !== undefined && !SETTINGS[k](fixed))) throw new Error(`Uszkodzona kopia: ustawienie „${SETTING_LABEL[k] ?? k}” ma złą wartość.`)
      if (fixed !== undefined) settings[k] = fixed
      repaired.push(`${SETTING_LABEL[k] ?? k}: wartość spoza zakresu w kopii została pominięta${fixed === undefined ? ' (zostanie wartość domyślna)' : ''}`)
    }
    const ep = checkEdits(d.settings.txEdits, d.tx as Record<string, unknown>[])
    if (ep.length) throw new Error(`Uszkodzona kopia: ${ep.slice(0, 5).join('; ')}${ep.length > 5 ? ` (i ${ep.length - 5} więcej)` : ''}.`)
    orphanEdits = orphans(d.settings.txEdits, d.tx as Record<string, unknown>[])
  }
  const list = <T,>(t: string) => (Array.isArray(d[t]) ? d[t] as T[] : [])
  const manual = new Set(list<{ key: string; manual?: boolean }>('accounts').filter(a => a.manual).map(a => a.key))
  const splits = (d[SPLITS_SECTION] ?? {}) as SymbolSplits, snapshots = list<Snapshot>('snapshots')
  const warnings = [...collisions(list<Tx>('tx'), snapshots, manual, splits).map(collisionText), ...new Set(uncertainEntries(list<Tx>('tx'), snapshots, manual, splits).map(uncertainText)), ...isinWarnings(d, list<Tx>('tx'), snapshots, splits, settings?.txEdits)]
  return { warnings, version, exportedAt: typeof d.exportedAt === 'string' ? d.exportedAt : undefined, counts, missing, settings, orphanEdits, repaired, splits: d[SPLITS_SECTION] !== undefined, journal: d[JOURNAL_SECTION] !== undefined, instruments: d[INSTRUMENTS_SECTION] !== undefined, answers: d[ANSWERS_SECTION] !== undefined }
}

/**
 * #68: walory z kopii, pod którymi są dwa różne numery ISIN. Liczone tak samo jak po przywróceniu, w kolejności modelu: operacje
 * i raporty po nałożeniu rozdziału z kopii, a odpowiedź „dwa różne papiery” obejmuje też ISIN znany już tylko ze spisu walorów.
 */
function isinWarnings(d: Record<string, unknown>, stored: Tx[], storedSnapshots: Snapshot[], splits: SymbolSplits, txEdits: unknown): string[] {
  const reading = { txEdits: txEdits ?? {}, symbolSplits: splits }
  const tx = ledger(stored, reading), snapshots = reports(storedSnapshots, reading)
  const facts = instrumentFacts(splitFacts((d[INSTRUMENTS_SECTION] ?? {}) as Instruments, splits), tx, snapshots)
  const separated = separatedIsins(facts, (d[ANSWERS_SECTION] ?? {}) as IsinAnswers)
  const isinCount = (base: string) => {
    const inSplit = (s: string | undefined) => !!s && (s === base || partOf(s, splits)?.split.symbol === base)
    return new Set([
      ...tx.filter(t => inSplit(t.symbol) && (t.type === 'BUY' || t.type === 'SELL')).map(t => t.isin),
      ...snapshots.flatMap(s => s.positions).filter(p => inSplit(p.symbol)).map(p => p.isin),
      ...Object.entries(separated).filter(([s]) => inSplit(s)).flatMap(([, x]) => x),
    ].map(i => (i ?? '').trim().toUpperCase()).filter(Boolean)).size
  }
  return [...symbolConflicts(tx, snapshots, separated).values()]
    .filter(c => c.isins.length > 1)
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map(c => {
      const isins = c.isins.join(' i '), price = 'Jedna zapisana cena może dotyczyć tylko jednego z tych papierów.'
      const found = partOf(c.symbol, splits)
      // o tym, czy ekran wystarczy, decyduje liczba numerów w całym rozdziale (symbol i wydzielone walory), nie w jednym walorze
      const many = isinCount(found?.split.symbol ?? c.symbol) > 2
      const limit = many ? ' Ekran rozdziału wydziela tylko jeden dodatkowy walor, więc nie wszystkie numery da się rozdzielić.' : ''
      if (found) return `Wydzielony walor „${found.part.name}” (rozdział ${found.split.symbol}) ma w kopii różne numery ISIN: ${isins}. ${price} Po przywróceniu sprawdź ${many ? '' : 'i popraw '}ten rozdział w „Więcej”.${limit}`
      if (Object.hasOwn(splits, c.symbol)) return `Pod symbolem ${c.symbol} mimo rozdziału zostają w kopii różne numery ISIN: ${isins}. ${price} Po przywróceniu możesz uzupełnić istniejący rozdział w „Więcej”.${limit}`
      return `Symbol ${c.symbol} ma w kopii różne numery ISIN: ${isins}. ${price} Po przywróceniu możesz je rozdzielić w „Więcej”.${limit}`
    })
}

/** Identyfikatory korekt, dla których w kopii nie ma operacji o tym identyfikatorze (pusta korekta `null` się nie liczy). */
export function orphans(edits: unknown, tx: Record<string, unknown>[]): string[] {
  if (!isObj(edits)) return []
  const have = new Set(tx.map(t => t.extId).filter(x => typeof x === 'string'))
  return Object.entries(edits).filter(([id, e]) => e !== null && !have.has(id)).map(([id]) => id).sort()
}

/**
 * Korekty wpisów z importu (#20): dozwolone pola i typy, a operacja PO nałożeniu korekty musi przejść tę samą kontrolę
 * co każda inna. Korekta bez wpisu w kopii (osierocona) zostaje – wróci do pracy po ponownym imporcie pliku.
 */
export function checkEdits(edits: unknown, tx: Record<string, unknown>[]): string[] {
  if (!isObj(edits)) return []
  const out: string[] = []
  const byExt = new Map(tx.filter(t => typeof t.extId === 'string').map(t => [t.extId as string, t]))
  for (const [id, e] of Object.entries(edits)) {
    if (e === null) continue
    const pr = editProblems(e)
    for (const x of pr) out.push(`korekta wpisu ${id}: ${x}`)
    const t = byExt.get(id)
    if (!pr.length && t) {
      // #107: sprzeczność odziedziczona (stary podział z kwotą w samym wpisie) nie może blokować kopii przez korektę, która jej nie dotyczy,
      // np. samą notatkę. Korekta, która wpisuje podziałowi nową niezerową kwotę, cenę albo prowizję, to nowy błąd – odrzucamy.
      const ed = e as Record<string, unknown>
      const inherited = splitCash(t) && !(['amount', 'price', 'fee'] as const).some(k => k in ed && ed[k] !== 0 && ed[k] !== t[k])
      for (const x of txProblems({ ...t, ...ed }, !inherited)) out.push(`korekta wpisu ${id}: po nałożeniu – ${x}`)
    }
  }
  return out
}

/** Czy klucz meta jest sklasyfikowany (ustawienie, pamięć podręczna albo lokalny). */
export function knownMetaKey(k: string) {
  return k === SPLITS_SECTION || k === JOURNAL_SECTION || k === INSTRUMENTS_SECTION || k === ANSWERS_SECTION || SETTINGS_KEYS.includes(k) || LOCAL_KEYS.includes(k) || CACHE_KEYS.some(c => c.endsWith(':') ? k.startsWith(c) : k === c)
}

/** Klucze główne tabel (jak w bazie) – powtórzony klucz nadpisałby wiersz po cichu. */
const PK: Record<TableName, (r: Record<string, unknown>) => unknown> = {
  tx: r => r.id, accounts: r => r.key, raw: r => r.key, snapshots: r => r.account, prices: r => r.symbol,
  losses: r => r.year, issues: r => r.id, wealth: r => r.id, valuations: r => r.account === undefined || r.date === undefined ? undefined : `${r.account} ${r.date}`,
}
/** Klucze, które muszą być podane (reszta tabel ma klucz nadawany przez bazę). */
const PK_REQUIRED: TableName[] = ['accounts', 'raw', 'snapshots', 'prices', 'losses', 'valuations', 'wealth']
const okDate = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v))
const fin = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

/** Sprawdza wiersze: klucze, powiązania z rachunkami, pola wymagane dla typu operacji, daty. */
export function checkRows(d: Record<string, unknown>): string[] {
  const out: string[] = []
  const rows = (t: TableName) => (d[t] as Record<string, unknown>[] | undefined) ?? []
  for (const t of TABLES) {
    const seen = new Map<unknown, number>()
    rows(t).forEach((r, i) => {
      const k = PK[t](r)
      if (k === undefined || k === null) { if (PK_REQUIRED.includes(t)) out.push(`${t} nr ${i + 1}: brak klucza`); return }
      if (seen.has(k)) out.push(`${t} nr ${seen.get(k)! + 1} i ${i + 1}: ten sam klucz ${String(k)}`)
      else seen.set(k, i)
    })
  }
  const ext = new Map<string, number>()
  const accounts = new Set(rows('accounts').map(a => a.key))
  rows('tx').forEach((x, i) => {
    const n = `transakcja nr ${i + 1}`
    if (typeof x.account !== 'string' || !accounts.has(x.account)) out.push(`${n}: rachunek ${String(x.account)} nie istnieje w kopii`)
    for (const pr of txProblems(x, false)) out.push(`${n}: ${pr}`)
    if (typeof x.extId === 'string' && x.extId) {
      if (ext.has(x.extId)) out.push(`transakcje nr ${ext.get(x.extId)! + 1} i ${i + 1}: ten sam identyfikator importu`)
      else ext.set(x.extId, i)
    }
  })
  rows('snapshots').forEach((s, i) => checkSnapshot(s, `raport nr ${i + 1}`, accounts, out))
  rows('valuations').forEach((v, i) => {
    if (!okDate(v.date)) out.push(`wycena nr ${i + 1}: błędna data`)
    for (const k of ['cash', 'instruments', 'foreign', 'total']) if (v[k] !== undefined && !fin(v[k])) out.push(`wycena nr ${i + 1}: pole ${k} nie jest liczbą`)
  })
  rows('accounts').forEach((a, i) => { for (const k of ['label', 'wrapper']) if (typeof a[k] !== 'string') out.push(`rachunek nr ${i + 1}: brak pola ${k}`) })
  rows('losses').forEach((l, i) => { for (const e of lossProblems(l)) out.push(`strata nr ${i + 1}: ${e}`) }) // A02: stary i nowy format
  rows('wealth').forEach((w, i) => { for (const e of wealthProblems(w)) out.push(`majątek nr ${i + 1}: ${e}`) })
  rows('prices').forEach((p, i) => { if (!fin(p.price) || !okDate(p.asOf) || typeof p.currency !== 'string' || !p.currency) out.push(`cena nr ${i + 1}: błędna cena, waluta lub data`) })
  return out
}

/**
 * Raport stanu: pola, których używa wycena – zły element (np. pusty wiersz pozycji) zatrzymałby przeliczenie
 * dopiero PO zastąpieniu bazy (#20, weryfikacja po wdrożeniu). Sprawdzamy też poprzedni stan (`previous`).
 * Poprzednik z innego rachunku (#49) nie blokuje kopii – aplikacja oznacza go i nie pozwala przywrócić.
 */
function checkSnapshot(s: unknown, n: string, accounts: Set<unknown>, out: string[], nested = false) {
  if (!isObj(s)) { out.push(`${n}: zły format`); return }
  if (!nested && !accounts.has(s.account)) out.push(`${n}: rachunek ${String(s.account)} nie istnieje w kopii`)
  if (nested && typeof s.account !== 'string') out.push(`${n}: brak rachunku`)
  if (!okDate(s.asOf)) out.push(`${n}: błędna data`)
  if (s.cash !== undefined && !fin(s.cash)) out.push(`${n}: wolne środki nie są liczbą`)
  if (s.cashCurrency !== undefined && (typeof s.cashCurrency !== 'string' || !s.cashCurrency)) out.push(`${n}: błędna waluta wolnych środków`)
  if (!Array.isArray(s.positions)) out.push(`${n}: brak listy pozycji`)
  else s.positions.forEach((p: unknown, j: number) => {
    const m = `${n}, pozycja ${j + 1}`
    if (!isObj(p)) { out.push(`${m}: pusty albo błędny wiersz`); return }
    if (typeof p.symbol !== 'string' || !p.symbol) out.push(`${m}: brak pola symbol`)
    if (!fin(p.quantity)) out.push(`${m}: pole quantity nie jest liczbą`)
    if (!fin(p.value)) out.push(`${m}: pole value nie jest liczbą`)
    if (p.price !== null && p.price !== undefined && !fin(p.price)) out.push(`${m}: pole price nie jest liczbą`)
    if (p.cost !== null && p.cost !== undefined && !fin(p.cost)) out.push(`${m}: pole cost nie jest liczbą`)
    if (typeof p.valueCurrency !== 'string' || !p.valueCurrency) out.push(`${m}: brak pola valueCurrency`)
    if (p.currency !== undefined && (typeof p.currency !== 'string' || !p.currency)) out.push(`${m}: błędne pole currency`)
  })
  if (s.previous !== undefined && s.previous !== null) {
    if (nested) out.push(`${n}: poprzedni stan nie może mieć własnego poprzednika`)
    else checkSnapshot(s.previous, `${n}, poprzedni stan`, accounts, out, true)
  }
}
