/**
 * Wynik portfela z oddzielonymi przepływami (etap 2).
 * Wpłaty, wypłaty i przelewy z zewnątrz nie są zyskiem. Wynik = wartość dziś − wpłaty netto,
 * rozbity na: handel (zrealizowany), niezrealizowany, dywidendy, odsetki, opłaty, podatki, różnice kursowe i inne.
 * XIRR = roczna stopa zwrotu z uwzględnieniem terminów wpłat („mój wynik”).
 * TWR (do porównań z benchmarkiem) wymaga historii wycen – etap 3.
 */
import { coverage, type Capital, type CapitalConfirmed, type CapitalFlows } from './capital'
import type { Snapshot, Tx } from './types'
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'
import { checkTransfers, type TransferCheck } from './transfers'

export interface CashFlow { date: string; amount: number } // z perspektywy inwestora: wpłata < 0, wypłata i wartość końcowa > 0

const YEAR_MS = 365.25 * 864e5
/** A16: dlaczego stopy rocznej nie da się policzyć. */
export type XirrReason = 'za mało przepływów' | 'okres krótszy niż dzień' | 'poza zakresem'
export type XirrResult = { rate: number; reason?: undefined } | { rate: null; reason: XirrReason }
/** Górna granica szukania stopy: 10 000 = 1 000 000% rocznie. */
export const XIRR_MAX = 10_000
/**
 * Wewnętrzna stopa zwrotu dla nieregularnych przepływów – wynik albo powód jego braku (A16).
 * Górna granica szukania jest podwajana od 10 (1000% rocznie) do XIRR_MAX; stopa powyżej to „poza zakresem”.
 */
export function xirrResult(flows: CashFlow[]): XirrResult {
  const f = flows.filter(x => Math.abs(x.amount) > 1e-9).sort((a, b) => a.date.localeCompare(b.date))
  if (f.length < 2 || !f.some(x => x.amount < 0) || !f.some(x => x.amount > 0)) return { rate: null, reason: 'za mało przepływów' }
  const t0 = Date.parse(f[0].date)
  const ts = f.map(x => (Date.parse(x.date) - t0) / YEAR_MS)
  if (ts[ts.length - 1] < 1 / 365) return { rate: null, reason: 'okres krótszy niż dzień' }
  const npv = (r: number) => f.reduce((s, x, i) => s + x.amount / Math.pow(1 + r, ts[i]), 0)
  let lo = -0.9999, hi = 10
  while (npv(lo) * npv(hi) > 0 && hi < XIRR_MAX) hi = Math.min(XIRR_MAX, hi * 2)
  if (npv(lo) * npv(hi) > 0) return { rate: null, reason: 'poza zakresem' }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid
    if (hi - lo < 1e-9 * Math.max(1, Math.abs(hi))) break
  }
  return { rate: (lo + hi) / 2 }
}
/** Wewnętrzna stopa zwrotu; null, gdy nie da się policzyć (powód: `xirrResult`). */
export function xirr(flows: CashFlow[]): number | null { return xirrResult(flows).rate }

export interface Performance {
  deposits: number; withdrawals: number; transfersIn: number; openingInKind: number; netInvested: number
  holdingsValue: number; cashValue: number; endValue: number; missingPrices: number
  result: number; resultPct: number | null; xirr: number | null
  /** A16: powód braku stopy rocznej, gdy wynika z samych przepływów (nie z braków w danych – te mają własne komunikaty). */
  xirrReason?: XirrReason
  /** Liczba pozycji z historii bez wyceny: kwota `result` jest wtedy zaniżona o nieznaną wartość, a % i XIRR nie są liczone (#58). */
  incomplete: number
  /** #160: sprzedaże w widoku bez zakupu w historii (koszt nieznany) i przychód z tych sztuk – wynik jest zawyżony najwyżej o tę kwotę, % i XIRR nie są liczone. */
  uncosted: number; uncostedRevenue: number
  /** #161: znany koszt zakupu pozycji bez ceny (zł). Ich wartość jest nieznana, więc ta kwota nie jest stratą ani „różnicą kursową”. */
  unpricedCost: number
  /** Suma wniesionych pieniędzy i papierów (podstawa % wyniku). */
  paidIn: number
  /** Wynik / zysk niezrealizowany zawiera niesprawdzony ręczny koszt (#301). */
  unchecked?: boolean; uncheckedUnrealized?: boolean
  parts: { realized: number; unrealized: number; dividends: number; interest: number; fees: number; taxes: number; other: number }
  /** #93: wpłaty i wypłaty potwierdzone z datą późniejszą niż ostatnia wycena rachunku – poza kapitałem i wynikiem do czasu nowszego stanu. */
  pendingCapital: { account: string; date: string; amount: number; asOf: string }[]
  /** Wolne środki per rachunek i waluta. */
  cash: { account: string; currency: string; amount: number; pln: number; fromReport?: string }[]
  /** Wartość rachunków bez historii operacji (z raportu): wchodzi do wartości portfela, ale nie do wyniku i XIRR. */
  untracked: number
  untrackedAccounts: string[]
  /** #93: rachunki z raportów, których wpłaty potwierdził użytkownik – cała ich wartość wchodzi do wyniku. */
  capitalAccounts: string[]
  /** #93 etap 1: rachunki z wpisami, których ostatnia wycena nie pokrywa – poza wynikiem, z opisem brakującego zakresu. */
  capitalGaps: { account: string; asOf: string; missing: string[] }[]
  /** #93: z nich te bez dat wpłat (kwoty roczne albo suma) – w wyniku kwotowym tak, w XIRR nie. */
  xirrExcluded: string[]
  /** #64: przelewy własne bez pary; `preliminary` = wynik i XIRR wstępne do wyjaśnienia drugiej strony. */
  transfers: TransferCheck
}

/**
 * @param keep które rachunki wchodzą do zestawienia. Każdy przelew (TRANSFER) jest przepływem na swoim rachunku (#64):
 *             obie strony w zbiorze znoszą się rachunkowo, samotna strona liczy się jak wpłata/wypłata – nigdy jak zysk.
 *             Wynik nie zależy od tego, czy w bazie są inne, niezwiązane rachunki.
 */
export function performance(engine: TaxEngine, tx: Tx[], holdings: Holding[], fx: FX, keep: (account: string) => boolean, today = new Date().toISOString(), reports: Snapshot[] = [], capital: CapitalFlows = {}, confirmed: CapitalConfirmed = {}): Performance {
  const flows: CashFlow[] = []
  let deposits = 0, withdrawals = 0, transfersIn = 0, openingInKind = 0
  const bal = new Map<string, number>() // klucz: rachunek§waluta
  let acc = ''
  const addBal = (c: string, v: number) => { const k = acc + '§' + c; bal.set(k, (bal.get(k) ?? 0) + v) }

  for (const t of tx) {
    if (!keep(t.account)) continue
    acc = t.account
    if (t.type === 'BUY') {
      if (t.source === 'opening') { // bilans otwarcia: papiery wniesione „w naturze”, bez gotówki
        const v = (t.quantity * t.price + t.fee) * fx.rate(t.currency, t.date)
        openingInKind += v; flows.push({ date: t.date, amount: -v })
      } else addBal(t.currency, -(t.quantity * t.price + t.fee))
    } else if (t.type === 'SELL') addBal(t.currency, t.quantity * t.price - t.fee)
    else if (t.type !== 'SPLIT') addBal(t.currency, t.amount) // #107: podział zmienia tylko liczbę sztuk – kwota w takim wierszu nie jest gotówką
  }
  for (const e of engine.cash) {
    if (!keep(e.account)) continue
    // bilans otwarcia gotówki: środki z raportu wniesione „w naturze”, nie wpłata i nie zysk
    if (e.source === 'opening' && (e.type === 'DEPOSIT' || e.type === 'WITHDRAWAL')) { openingInKind += e.pln; flows.push({ date: e.date, amount: -e.pln }) }
    else if (e.type === 'DEPOSIT') { deposits += e.pln; flows.push({ date: e.date, amount: -e.pln }) }
    else if (e.type === 'WITHDRAWAL') { withdrawals += e.pln; flows.push({ date: e.date, amount: -e.pln }) }
    else if (e.type === 'TRANSFER') { transfersIn += e.pln; flows.push({ date: e.date, amount: -e.pln }) }
  }
  const mine = holdings.filter(h => keep(h.account))
  // pozycje z raportu o znanym koszcie (obligacje: liczba × 100 zł, koszt wpisany ręcznie) wchodzą do wyniku:
  // koszt jak wniesiony w dniu zakupu, wartość dziś – reszta raportu (bez kosztu, gotówka) zostaje poza wynikiem
  // #93: rachunek z raportów z potwierdzonymi wpłatami: kapitałem są te wpłaty, a nie koszt pozycji (inaczej liczylibyśmy go dwa razy)
  const rep = reports.filter(r => keep(r.account))
  const cap = new Map<string, Capital>()
  const pendingCapital: Performance['pendingCapital'] = []
  const capitalGaps: Performance['capitalGaps'] = []
  for (const r of rep) {
    // #93: wspólna reguła pokrycia – rachunek wchodzi do wyniku tylko wtedy, gdy ostatnia wycena obejmuje cały zakres wpisów
    const cov = coverage(capital[r.account], r.asOf, confirmed[r.account])
    // przepływ późniejszy niż ostatnia wycena czeka na nowszy stan (saldo go jeszcze nie obejmuje)
    for (const f of cov.pending) pendingCapital.push({ account: r.account, date: f.date, amount: f.amount, asOf: r.asOf.slice(0, 10) })
    if (cov.capital) cap.set(r.account, cov.capital)
    else if (cov.missing.length) capitalGaps.push({ account: r.account, asOf: r.asOf.slice(0, 10), missing: cov.missing })
  }
  for (const c of cap.values()) {
    deposits += c.deposits; withdrawals -= c.withdrawals
    if (c.dated) for (const f of c.flows) flows.push({ date: f.date, amount: -f.amount })
  }
  const known = mine.filter(h => h.fromReport && !cap.has(h.account) && h.value !== null && h.gain !== null)
  for (const h of known) { openingInKind += h.cost; flows.push({ date: h.firstLot, amount: -h.cost }) }
  const holdingsValue = mine.reduce((s, h) => s + (h.value ?? 0), 0)
  const missingPrices = mine.filter(h => h.value === null).length
  // pozycja kupiona w historii, której wartości nie znamy: brak ceny to nie strata – wynik jest wtedy niemiarodajny
  const incomplete = mine.filter(h => h.value === null && (!h.fromReport || cap.has(h.account))).length
  const cash: Performance['cash'] = [...bal].filter(([, v]) => Math.abs(v) > 0.005).map(([k, amount]) => {
    const [account, currency] = k.split('§')
    return { account, currency, amount, pln: amount * fx.rate(currency, today, false) }
  })
  for (const r of rep) if (r.cash) { const c = r.cashCurrency ?? 'PLN', pln = c === 'PLN' ? r.cash : r.cash * fx.rate(c, r.asOf, false); cash.push({ account: r.account, currency: c, amount: r.cash, pln, fromReport: r.asOf }) }
  const cashValue = cash.reduce((s, c) => s + c.pln, 0)
  const endValue = holdingsValue + cashValue
  const untracked = mine.filter(h => h.fromReport && !cap.has(h.account) && !known.includes(h)).reduce((s, h) => s + (h.value ?? 0), 0) + cash.filter(c => c.fromReport && !cap.has(c.account)).reduce((s, c) => s + c.pln, 0)
  // bez dat wpłat nie ma XIRR: wartość takich rachunków i ich wpłaty zostają poza przepływami XIRR
  const undated = new Set([...cap].filter(([, c]) => !c.dated).map(([a]) => a))
  const undatedValue = mine.filter(h => undated.has(h.account)).reduce((s, h) => s + (h.value ?? 0), 0) + cash.filter(c => undated.has(c.account)).reduce((s, c) => s + c.pln, 0)
  const netInvested = deposits + withdrawals + transfersIn + openingInKind
  const paidIn = deposits + Math.max(0, transfersIn) + openingInKind
  const result = endValue - untracked - netInvested
  if (endValue - untracked - undatedValue > 0) flows.push({ date: today, amount: endValue - untracked - undatedValue })

  const ev = engine.cash.filter(e => keep(e.account))
  const sum = (...types: string[]) => ev.filter(e => types.includes(e.type)).reduce((s, e) => s + e.pln, 0)
  const mySales = engine.sales.filter(s => keep(s.account))
  const realized = mySales.reduce((s, x) => s + x.income, 0)
  const uncosted = mySales.filter(x => x.missing).length, uncostedRevenue = mySales.reduce((s, x) => s + (x.missingRevenue ?? 0), 0)
  // #161: pozycja z historii bez ceny – jej koszt znamy, wartości nie; nie wliczamy jej do żadnego składnika wyniku
  const unpricedCost = mine.filter(h => h.value === null && (!h.fromReport || cap.has(h.account))).reduce((s, h) => s + h.cost, 0)
  const unrealized = mine.filter(h => !h.fromReport || known.includes(h) || cap.has(h.account)).reduce((s, h) => s + (h.gain ?? 0), 0)
  const parts = { realized, unrealized, dividends: sum('DIVIDEND'), interest: sum('INTEREST'), fees: sum('FEE'), taxes: sum('WHT', 'INTEREST_TAX'), other: 0 }
  // „inne” to reszta ze ZNANYCH składników: koszt pozycji bez ceny nie jest różnicą kursową (#161)
  parts.other = result + unpricedCost - (parts.realized + parts.unrealized + parts.dividends + parts.interest + parts.fees + parts.taxes)
  const rate: XirrResult | { rate: null; reason?: undefined } = incomplete || uncosted ? { rate: null } : xirrResult(flows)
  // #301: czy wynik (albo jego część niezrealizowana) liczony jest z niesprawdzonego kosztu
  const unchecked = known.some(h => h.costUnchecked), uncheckedUnrealized = mine.some(h => h.costUnchecked && (known.includes(h) || cap.has(h.account)))
  return { ...(unchecked ? { unchecked } : {}), ...(uncheckedUnrealized ? { uncheckedUnrealized } : {}), deposits, withdrawals, transfersIn, openingInKind, netInvested, holdingsValue, cashValue, endValue, missingPrices,
    // % liczony od sumy wniesionych pieniędzy (wpłaty, przelewy z zewnątrz, papiery wniesione) – od wpłat netto wychodziłby
    // absurd, gdy prawie wszystko już wypłacono (np. −5 tys. zł przy 5 tys. zł netto = −99,9%)
    result, resultPct: paidIn > 0 && !incomplete && !uncosted ? (result / paidIn) * 100 : null, paidIn, xirr: rate.rate, ...(rate.reason && !incomplete && !uncosted ? { xirrReason: rate.reason } : {}), incomplete, uncosted, uncostedRevenue, unpricedCost, parts, cash, pendingCapital,
    untracked, untrackedAccounts: [...new Set(rep.filter(r => !cap.has(r.account)).map(r => r.account))], capitalAccounts: [...cap.keys()], capitalGaps, xirrExcluded: [...undated],
    transfers: checkTransfers(engine.cash.filter(e => e.type === 'TRANSFER'), keep) }
}
