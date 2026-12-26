/**
 * Dzień rozrachunku sprzedaży (stan na grudzień 2026 – weryfikuj co roku).
 *
 * Po co: przychód ze zbycia papierów powstaje w chwili przeniesienia własności na nabywcę (art. 17 ust. 1ab pkt 1 ustawy o PIT),
 * a w obrocie zorganizowanym własność przechodzi z chwilą zapisu na rachunku, czyli w dniu rozrachunku (art. 7 ust. 2 ustawy
 * o obrocie instrumentami finansowymi). Domy maklerskie wykazują więc sprzedaż w PIT-8C według dnia rozrachunku: sprzedaż
 * z ostatnich sesji roku trafia do roku następnego, a kurs NBP jest z dnia roboczego przed rozrachunkiem (art. 11a).
 * Silnik podatkowy liczy rok i kurs sprzedaży na rachunkach opodatkowanych według dnia wyliczonego tutaj.
 *
 * Cykl rozrachunku:
 * - GPW (KDPW) i pozostałe rynki europejskie: T+3 do 5.10.2014, T+2 od 6.10.2014, T+1 od 11.10.2027,
 * - USA: T+3 do 4.09.2017, T+2 od 5.09.2017, T+1 od 28.05.2024.
 * Dni bez rozrachunku (soboty i niedziele zawsze):
 * - GPW: 1 i 6 stycznia, Wielki Piątek, Poniedziałek Wielkanocny, 1 i 3 maja, Boże Ciało, 15 sierpnia, 1 i 11 listopada, 24–26 i 31 grudnia,
 * - USA: dni wolne giełdy nowojorskiej (Nowy Rok, dzień M.L. Kinga, Dzień Prezydentów, Wielki Piątek, Memorial Day, Juneteenth od 2022 r.,
 *   4 lipca, Labor Day, Święto Dziękczynienia, Boże Narodzenie; święto w sobotę przechodzi na piątek, w niedzielę na poniedziałek),
 * - pozostałe rynki: 1 stycznia, Wielki Piątek, Poniedziałek Wielkanocny, 1 maja, 25 i 26 grudnia (kalendarz TARGET).
 * Broker może rozliczać inaczej (np. własny rejestr ułamków, inny rynek notowania) – wynik jest wyliczeniem z kalendarza, rozstrzyga PIT-8C.
 */
import { fileSymbol } from './paperId'

export type Market = 'PL' | 'US' | 'EU'

const FOREIGN = /\.([A-Z]{2})$/
/** Rynek z końcówki symbolu; bez końcówki decyduje waluta (PLN = GPW, USD = USA, inne = Europa). */
export function marketOf(symbol: string | undefined, currency: string): Market {
  // walor wydzielony spod wspólnego symbolu (#68, „ABC.DE~ISIN”) jest notowany tam, gdzie symbol z pliku
  const suffix = (symbol ? fileSymbol(symbol) : undefined)?.toUpperCase().match(FOREIGN)?.[1]
  if (suffix) return suffix === 'PL' ? 'PL' : suffix === 'US' ? 'US' : 'EU'
  const c = currency.toUpperCase()
  return c === 'PLN' ? 'PL' : c === 'USD' ? 'US' : 'EU'
}

const pad = (n: number) => String(n).padStart(2, '0')
const add = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()
/** Niedziela wielkanocna (kalendarz gregoriański, algorytm Meeusa). */
function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), dayOf = ((h + l - 7 * m + 114) % 31) + 1
  return `${y}-${pad(month)}-${pad(dayOf)}`
}
/** n-ty (od 1) albo ostatni (n = −1) dany dzień tygodnia w miesiącu. */
function nth(y: number, month: number, wd: number, n: number): string {
  if (n > 0) { const first = `${y}-${pad(month)}-01`; return add(first, ((wd - weekday(first) + 7) % 7) + 7 * (n - 1)) }
  const last = add(month === 12 ? `${y + 1}-01-01` : `${y}-${pad(month + 1)}-01`, -1)
  return add(last, -((weekday(last) - wd + 7) % 7))
}
/** Święto o stałej dacie w USA: sobota → piątek, niedziela → poniedziałek. Nowy Rok w sobotę nie jest przenoszony. */
const observed = (day: string, saturday = true) => { const wd = weekday(day); return wd === 0 ? add(day, 1) : wd === 6 ? (saturday ? add(day, -1) : '') : day }
/** Dni zamknięcia poza kalendarzem (żałoba narodowa, huragan, jednorazowe święto). */
const ONE_OFF: Record<Market, string[]> = { PL: ['2018-11-12'], US: ['2012-10-29', '2012-10-30', '2018-12-05', '2025-01-09'], EU: [] }
const closedCache = new Map<string, Set<string>>()
function closedIn(m: Market, y: number): Set<string> {
  const key = `${m}${y}`, hit = closedCache.get(key)
  if (hit) return hit
  const e = easter(y), fixed = (...md: string[]) => md.map(x => `${y}-${x}`)
  const days = m === 'PL' ? [...fixed('01-01', '01-06', '05-01', '05-03', '08-15', '11-01', '11-11', '12-24', '12-25', '12-26', '12-31'), add(e, -2), add(e, 1), add(e, 60)]
    : m === 'EU' ? [...fixed('01-01', '05-01', '12-25', '12-26'), add(e, -2), add(e, 1)]
    : [observed(`${y}-01-01`, false), nth(y, 1, 1, 3), nth(y, 2, 1, 3), add(e, -2), nth(y, 5, 1, -1), ...(y >= 2022 ? [observed(`${y}-06-19`)] : []), observed(`${y}-07-04`),
      nth(y, 9, 1, 1), nth(y, 11, 4, 4), observed(`${y}-12-25`)]
  const set = new Set([...days, ...ONE_OFF[m]])
  closedCache.set(key, set)
  return set
}
const cycle = (m: Market, day: string) => (m === 'US' ? (day >= '2024-05-28' ? 1 : day >= '2017-09-05' ? 2 : 3) : day >= '2027-10-11' ? 1 : day >= '2014-10-06' ? 2 : 3)
const next = (day: string) => add(day, 1)
const open = (m: Market, day: string) => { const wd = weekday(day); return wd !== 0 && wd !== 6 && !closedIn(m, +day.slice(0, 4)).has(day) }

/** Dzień rozrachunku transakcji z dnia `tradeDay` (RRRR-MM-DD) na danym rynku. */
export function settleDay(tradeDay: string, market: Market): string {
  let day = tradeDay.slice(0, 10)
  for (let left = cycle(market, day); left > 0;) { day = next(day); if (open(market, day)) left-- }
  return day
}

/** Papiery spoza sesji: obligacje detaliczne Skarbu Państwa (np. EDO1036, dawne TOZ) i aktywa kwotowe (@…) – nie mają rozrachunku giełdowego. */
const OFF_EXCHANGE = /^(@|(EDO|TOS|TOZ|COI|ROS|ROD|OTS|DOS|DOR|ROR)\d{4}$)/

/**
 * Dzień rozrachunku transakcji: z kalendarza rynku, na którym papier jest notowany. Papier spoza sesji rozlicza się w dniu transakcji.
 */
export function settlementOf(t: { date: string; symbol?: string; currency: string }): string {
  const day = t.date.slice(0, 10)
  if (t.symbol && OFF_EXCHANGE.test(fileSymbol(t.symbol).toUpperCase())) return day
  return settleDay(day, marketOf(t.symbol, t.currency))
}

/** Dzień rozrachunku, gdy wypada w innym roku niż dzień transakcji; inaczej null. */
export function settlesNextYear(t: { date: string; symbol?: string; currency: string }): string | null {
  const day = t.date.slice(0, 10)
  if (day.slice(5, 7) !== '12' || day.slice(8) < '20') return null // szybka ścieżka: wcześniejsze sesje zawsze mieszczą się w roku
  const settle = settlementOf(t)
  return settle.slice(0, 4) !== day.slice(0, 4) ? settle : null
}

/** Ostatni dzień roku, z którego sprzedaż na danym rynku rozliczy się jeszcze w tym roku. */
export function lastSettledSession(year: number, market: Market): string {
  for (let d = 31; d > 1; d--) {
    const day = `${year}-12-${String(d).padStart(2, '0')}`
    if (open(market, day) && settleDay(day, market).slice(0, 4) === String(year)) return day
  }
  return `${year}-12-01`
}
export const MARKET_NAME: Record<Market, string> = { PL: 'GPW', US: 'giełdy w USA', EU: 'pozostałe giełdy zagraniczne' }
