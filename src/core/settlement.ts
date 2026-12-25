/**
 * Dzień rozrachunku sprzedaży na przełomie roku (stan na grudzień 2026 – weryfikuj co roku).
 *
 * Po co: przychód ze zbycia papierów powstaje w chwili przeniesienia własności na nabywcę (art. 17 ust. 1ab pkt 1 ustawy o PIT),
 * a w obrocie zorganizowanym własność przechodzi z chwilą zapisu na rachunku, czyli w dniu rozrachunku (art. 7 ust. 2 ustawy
 * o obrocie instrumentami finansowymi). Domy maklerskie wykazują więc sprzedaż z ostatnich sesji roku w PIT-8C za rok następny.
 * Aplikacja liczy rok według dnia transakcji – ten moduł tylko wskazuje sprzedaże, przy których oba lata się różnią.
 *
 * Reguły (uproszczone do końca grudnia i początku stycznia; pozostałe święta nie mają znaczenia dla przełomu roku):
 * - GPW (KDPW): T+2, od 11.10.2027 T+1; bez rozrachunku: soboty, niedziele, 24–26 i 31 grudnia, 1 i 6 stycznia,
 * - USA: T+1 (od 28.05.2024, wcześniej T+2); bez rozrachunku: soboty, niedziele, 25 grudnia, 1 stycznia,
 * - pozostałe rynki (Europa): T+2, od 11.10.2027 T+1; bez rozrachunku: soboty, niedziele, 25 i 26 grudnia, 1 stycznia.
 * Broker może rozliczać inaczej (np. własny rejestr ułamków) – wynik jest przesłanką do porównania z PIT-8C, nie rozstrzygnięciem.
 */
export type Market = 'PL' | 'US' | 'EU'

const FOREIGN = /\.([A-Z]{2})$/
/** Rynek z końcówki symbolu; bez końcówki decyduje waluta (PLN = GPW, USD = USA, inne = Europa). */
export function marketOf(symbol: string | undefined, currency: string): Market {
  const suffix = symbol?.toUpperCase().match(FOREIGN)?.[1]
  if (suffix) return suffix === 'PL' ? 'PL' : suffix === 'US' ? 'US' : 'EU'
  const c = currency.toUpperCase()
  return c === 'PLN' ? 'PL' : c === 'USD' ? 'US' : 'EU'
}

const CLOSED: Record<Market, string[]> = { PL: ['12-24', '12-25', '12-26', '12-31', '01-01', '01-06'], US: ['12-25', '01-01'], EU: ['12-25', '12-26', '01-01'] }
const EU_T1 = '2027-10-11', US_T1 = '2024-05-28'
const cycle = (m: Market, day: string) => (m === 'US' ? (day >= US_T1 ? 1 : 2) : day >= EU_T1 ? 1 : 2)
const next = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
const open = (m: Market, day: string) => { const wd = new Date(`${day}T00:00:00Z`).getUTCDay(); return wd !== 0 && wd !== 6 && !CLOSED[m].includes(day.slice(5)) }

/** Dzień rozrachunku transakcji z dnia `tradeDay` (RRRR-MM-DD) na danym rynku. */
export function settleDay(tradeDay: string, market: Market): string {
  let day = tradeDay.slice(0, 10)
  for (let left = cycle(market, day); left > 0;) { day = next(day); if (open(market, day)) left-- }
  return day
}

/** Papiery spoza sesji: obligacje detaliczne Skarbu Państwa (np. EDO1036, dawne TOZ) i aktywa kwotowe (@…) – nie mają rozrachunku giełdowego. */
const OFF_EXCHANGE = /^(@|(EDO|TOS|TOZ|COI|ROS|ROD|OTS|DOS|DOR|ROR)\d{4}$)/

/** Dzień rozrachunku, gdy wypada w innym roku niż dzień transakcji; inaczej null. */
export function settlesNextYear(t: { date: string; symbol?: string; currency: string }): string | null {
  const day = t.date.slice(0, 10)
  if (t.symbol && OFF_EXCHANGE.test(t.symbol.toUpperCase())) return null
  if (day.slice(5, 7) !== '12' || day.slice(8) < '24') return null // szybka ścieżka: wcześniejsze sesje zawsze mieszczą się w roku
  const settle = settleDay(day, marketOf(t.symbol, t.currency))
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
