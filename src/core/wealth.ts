/**
 * Majątek poza rachunkami inwestycyjnymi (etap M1: oszczędności). Czysta logika bez bazy.
 * Wpisy leżą w osobnej tabeli `wealth`: silnik podatkowy, wynik inwestycji, TWR i XIRR ich nie czytają.
 * Odsetki od oszczędności rozlicza bank (podatek pobierany u źródła), więc nie wchodzą do PIT-38.
 */

export const SAVING_TYPES = ['konto oszczędnościowe', 'lokata', 'konto osobiste', 'gotówka'] as const
export type SavingType = typeof SAVING_TYPES[number]

/** Saldo na dzień (RRRR-MM-DD), w walucie wpisu. */
export interface Balance { date: string; amount: number }

export interface Saving {
  id: string
  kind: 'saving'
  type: SavingType
  name: string
  bank?: string
  currency: string
  /** Historia sald; najnowszy wpis to saldo bieżące. Jeden wpis na dzień. */
  balances: Balance[]
  /** Oprocentowanie roczne w procentach (5 = 5%), tylko do szacunku odsetek. */
  rate?: number
  /** Dzień końca lokaty (RRRR-MM-DD). */
  until?: string
}
/** Kolejne etapy dopiszą tu kredyty i nieruchomości (pole `kind` rozróżnia rodzaj wpisu). */
export type WealthItem = Saving

/** Podatek od odsetek pobierany przez bank. */
export const INTEREST_TAX = 0.19
/** Po tylu dniach bez nowego salda aplikacja przypomina o aktualizacji. */
export const STALE_DAYS = 31

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z'))
const round2 = (v: number) => Math.round(v * 100) / 100

/** Kontrola wpisu przed zapisem i przy odtwarzaniu kopii. Pusta lista = wpis poprawny. */
export function wealthProblems(w: unknown): string[] {
  if (!isObj(w)) return ['zły format']
  const out: string[] = []
  if (typeof w.id !== 'string' || !w.id) out.push('brak identyfikatora')
  if (w.kind !== 'saving') return [...out, `nieznany rodzaj wpisu „${String(w.kind)}” (nowsza wersja aplikacji?)`]
  if (!SAVING_TYPES.includes(w.type as SavingType)) out.push('nieznany rodzaj oszczędności')
  if (typeof w.name !== 'string' || !w.name.trim()) out.push('brak nazwy')
  if (w.bank !== undefined && typeof w.bank !== 'string') out.push('błędna nazwa banku')
  if (typeof w.currency !== 'string' || !/^[A-Z]{3}$/.test(w.currency)) out.push('błędna waluta')
  if (w.rate !== undefined && !(fin(w.rate) && w.rate >= 0 && w.rate <= 100)) out.push('oprocentowanie poza zakresem 0–100%')
  if (w.until !== undefined && !isDay(w.until)) out.push('błędna data końca lokaty')
  if (!Array.isArray(w.balances)) out.push('brak historii sald')
  else {
    const seen = new Set<string>()
    w.balances.forEach((b: unknown, i: number) => {
      if (!isObj(b) || !isDay(b.date) || !fin(b.amount) || b.amount < 0) { out.push(`saldo nr ${i + 1}: błędna data albo kwota`); return }
      if (seen.has(b.date)) out.push(`saldo nr ${i + 1}: drugi wpis z dnia ${b.date}`)
      seen.add(b.date)
    })
  }
  return out
}

export const savings = (items: WealthItem[]): Saving[] => items.filter(w => w.kind === 'saving')
/** Historia sald od najstarszego. */
export const history = (s: Saving): Balance[] => [...s.balances].sort((a, b) => a.date.localeCompare(b.date))
/** Saldo obowiązujące w danym dniu: ostatni wpis nie późniejszy niż ten dzień. */
export function balanceAt(s: Saving, day: string): Balance | null {
  let best: Balance | null = null
  for (const b of s.balances) if (b.date <= day && (!best || b.date > best.date)) best = b
  return best
}
export const latest = (s: Saving): Balance | null => balanceAt(s, '9999-12-31')

/** Wpis salda z danego dnia zastępuje wcześniejszy wpis z tego samego dnia. */
export const withBalance = (s: Saving, b: Balance): Saving => ({ ...s, balances: history({ ...s, balances: [...s.balances.filter(x => x.date !== b.date), b] }) })
export const withoutBalance = (s: Saving, date: string): Saving => ({ ...s, balances: s.balances.filter(x => x.date !== date) })

const dayDiff = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000)
/** Liczba dni od ostatniego wpisu salda; null, gdy salda jeszcze nie ma. */
export function daysSinceUpdate(s: Saving, today: string): number | null {
  const b = latest(s)
  return b ? dayDiff(b.date, today) : null
}
/** Saldo do odświeżenia: ostatni wpis ma ponad 31 dni (puste konto nie wymaga przypominania). */
export function isStale(s: Saving, today: string): boolean {
  const b = latest(s), d = daysSinceUpdate(s, today)
  return !!b && b.amount > 0 && d !== null && d > STALE_DAYS
}
/** Lokata przed terminem (albo bez podanego terminu) – pieniądze nie są dostępne od ręki. */
export const isLocked = (s: Saving, today: string) => s.type === 'lokata' && (!s.until || s.until >= today)
/** Lokata, której termin minął – saldo liczy się już jako dostępne, wpis warto zaktualizować. */
export const isMatured = (s: Saving, today: string) => s.type === 'lokata' && !!s.until && s.until < today

/** Szacunek odsetek za 12 miesięcy od bieżącego salda, w walucie wpisu: brutto i po podatku pobieranym przez bank. */
export function yearlyInterest(s: Saving): { gross: number; net: number } | null {
  const b = latest(s)
  if (!b || s.rate === undefined) return null
  const gross = round2(b.amount * s.rate / 100)
  return { gross, net: round2(gross * (1 - INTEREST_TAX)) }
}

export interface SavingRow {
  item: Saving
  /** Bieżące saldo w walucie wpisu (0, gdy brak wpisu). */
  amount: number
  asOf: string | null
  /** Saldo w złotych; null, gdy brakuje kursu waluty. */
  pln: number | null
  locked: boolean
  matured: boolean
  stale: boolean
  /** Szacunek odsetek netto za rok w złotych; null bez oprocentowania albo kursu. */
  interestNet: number | null
}
export interface SavingsSummary {
  rows: SavingRow[]
  /** Dostępne od ręki (konta, gotówka, lokaty po terminie), zł. */
  available: number
  /** Na lokatach przed terminem, zł. */
  locked: number
  total: number
  /** Szacunek odsetek netto za rok, zł (tylko wpisy z oprocentowaniem). */
  interestNet: number
  /** Wpisy bez kursu waluty – poza sumami w złotych. */
  unconverted: SavingRow[]
  stale: SavingRow[]
}

/**
 * Zestawienie oszczędności na dzień. `rate` zwraca kurs waluty do złotego albo null, gdy kursu nie ma –
 * taki wpis zostaje poza sumami (bez kursu 0 ani 1) i jest wymieniony osobno.
 */
export function savingsSummary(items: WealthItem[], today: string, rate: (currency: string) => number | null): SavingsSummary {
  const rows = savings(items).map((item): SavingRow => {
    const b = balanceAt(item, today), amount = b?.amount ?? 0
    const r = item.currency === 'PLN' ? 1 : rate(item.currency)
    const interest = yearlyInterest(item)
    return { item, amount, asOf: b?.date ?? null, pln: r === null ? null : round2(amount * r), locked: isLocked(item, today), matured: isMatured(item, today),
      stale: isStale(item, today), interestNet: interest && r !== null ? round2(interest.net * r) : null }
  }).sort((a, b) => Number(a.locked) - Number(b.locked) || (b.pln ?? 0) - (a.pln ?? 0) || a.item.name.localeCompare(b.item.name, 'pl'))
  const sum = (xs: SavingRow[], f: (r: SavingRow) => number | null) => round2(xs.reduce((s, r) => s + (f(r) ?? 0), 0))
  const available = sum(rows.filter(r => !r.locked), r => r.pln), locked = sum(rows.filter(r => r.locked), r => r.pln)
  return { rows, available, locked, total: round2(available + locked), interestNet: sum(rows, r => r.interestNet),
    unconverted: rows.filter(r => r.pln === null && r.amount > 0), stale: rows.filter(r => r.stale) }
}
