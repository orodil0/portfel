/**
 * Wynik portfela z oddzielonymi przepływami (etap 2).
 * Wpłaty, wypłaty i przelewy z zewnątrz nie są zyskiem. Wynik = wartość dziś − wpłaty netto,
 * rozbity na: handel (zrealizowany), niezrealizowany, dywidendy, odsetki, opłaty, podatki, różnice kursowe i inne.
 * XIRR = roczna stopa zwrotu z uwzględnieniem terminów wpłat („mój wynik”).
 * TWR (do porównań z benchmarkiem) wymaga historii wycen – etap 3.
 */
import type { Snapshot, Tx } from './types'
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'
import { checkTransfers, type TransferCheck } from './transfers'

export interface CashFlow { date: string; amount: number } // z perspektywy inwestora: wpłata < 0, wypłata i wartość końcowa > 0

const YEAR_MS = 365.25 * 864e5
/** Wewnętrzna stopa zwrotu dla nieregularnych przepływów. null, gdy nie da się policzyć. */
export function xirr(flows: CashFlow[]): number | null {
  const f = flows.filter(x => Math.abs(x.amount) > 1e-9).sort((a, b) => a.date.localeCompare(b.date))
  if (f.length < 2 || !f.some(x => x.amount < 0) || !f.some(x => x.amount > 0)) return null
  const t0 = Date.parse(f[0].date)
  const ts = f.map(x => (Date.parse(x.date) - t0) / YEAR_MS)
  if (ts[ts.length - 1] < 1 / 365) return null
  const npv = (r: number) => f.reduce((s, x, i) => s + x.amount / Math.pow(1 + r, ts[i]), 0)
  let lo = -0.9999, hi = 10
  if (npv(lo) * npv(hi) > 0) return null
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid
    if (hi - lo < 1e-9) break
  }
  return (lo + hi) / 2
}

export interface Performance {
  deposits: number; withdrawals: number; transfersIn: number; openingInKind: number; netInvested: number
  holdingsValue: number; cashValue: number; endValue: number; missingPrices: number
  result: number; resultPct: number | null; xirr: number | null
  /** Liczba pozycji z historii bez wyceny: kwota `result` jest wtedy zaniżona o nieznaną wartość, a % i XIRR nie są liczone (#58). */
  incomplete: number
  /** Suma wniesionych pieniędzy i papierów (podstawa % wyniku). */
  paidIn: number
  parts: { realized: number; unrealized: number; dividends: number; interest: number; fees: number; taxes: number; other: number }
  /** Wolne środki per rachunek i waluta. */
  cash: { account: string; currency: string; amount: number; pln: number; fromReport?: string }[]
  /** Wartość rachunków bez historii operacji (z raportu): wchodzi do wartości portfela, ale nie do wyniku i XIRR. */
  untracked: number
  untrackedAccounts: string[]
  /** #64: przelewy własne bez pary; `preliminary` = wynik i XIRR wstępne do wyjaśnienia drugiej strony. */
  transfers: TransferCheck
}

/**
 * @param keep które rachunki wchodzą do zestawienia. Każdy przelew (TRANSFER) jest przepływem na swoim rachunku (#64):
 *             obie strony w zbiorze znoszą się rachunkowo, samotna strona liczy się jak wpłata/wypłata – nigdy jak zysk.
 *             Wynik nie zależy od tego, czy w bazie są inne, niezwiązane rachunki.
 */
export function performance(engine: TaxEngine, tx: Tx[], holdings: Holding[], fx: FX, keep: (account: string) => boolean, today = new Date().toISOString(), reports: Snapshot[] = []): Performance {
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
    else addBal(t.currency, t.amount)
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
  const known = mine.filter(h => h.fromReport && h.value !== null && h.gain !== null)
  for (const h of known) { openingInKind += h.cost; flows.push({ date: h.firstLot, amount: -h.cost }) }
  const holdingsValue = mine.reduce((s, h) => s + (h.value ?? 0), 0)
  const missingPrices = mine.filter(h => h.value === null).length
  // pozycja kupiona w historii, której wartości nie znamy: brak ceny to nie strata – wynik jest wtedy niemiarodajny
  const incomplete = mine.filter(h => h.value === null && !h.fromReport).length
  const cash: Performance['cash'] = [...bal].filter(([, v]) => Math.abs(v) > 0.005).map(([k, amount]) => {
    const [account, currency] = k.split('§')
    return { account, currency, amount, pln: amount * fx.rate(currency, today, false) }
  })
  const rep = reports.filter(r => keep(r.account))
  for (const r of rep) if (r.cash) { const c = r.cashCurrency ?? 'PLN', pln = c === 'PLN' ? r.cash : r.cash * fx.rate(c, r.asOf, false); cash.push({ account: r.account, currency: c, amount: r.cash, pln, fromReport: r.asOf }) }
  const cashValue = cash.reduce((s, c) => s + c.pln, 0)
  const endValue = holdingsValue + cashValue
  const untracked = mine.filter(h => h.fromReport && !known.includes(h)).reduce((s, h) => s + (h.value ?? 0), 0) + cash.filter(c => c.fromReport).reduce((s, c) => s + c.pln, 0)
  const netInvested = deposits + withdrawals + transfersIn + openingInKind
  const paidIn = deposits + Math.max(0, transfersIn) + openingInKind
  const result = endValue - untracked - netInvested
  if (endValue - untracked > 0) flows.push({ date: today, amount: endValue - untracked })

  const ev = engine.cash.filter(e => keep(e.account))
  const sum = (...types: string[]) => ev.filter(e => types.includes(e.type)).reduce((s, e) => s + e.pln, 0)
  const realized = engine.sales.filter(s => keep(s.account)).reduce((s, x) => s + x.income, 0)
  const unrealized = mine.filter(h => !h.fromReport || known.includes(h)).reduce((s, h) => s + (h.gain ?? 0), 0)
  const parts = { realized, unrealized, dividends: sum('DIVIDEND'), interest: sum('INTEREST'), fees: sum('FEE'), taxes: sum('WHT', 'INTEREST_TAX'), other: 0 }
  parts.other = result - (parts.realized + parts.unrealized + parts.dividends + parts.interest + parts.fees + parts.taxes)
  return { deposits, withdrawals, transfersIn, openingInKind, netInvested, holdingsValue, cashValue, endValue, missingPrices,
    // % liczony od sumy wniesionych pieniędzy (wpłaty, przelewy z zewnątrz, papiery wniesione) – od wpłat netto wychodziłby
    // absurd, gdy prawie wszystko już wypłacono (np. −5 tys. zł przy 5 tys. zł netto = −99,9%)
    result, resultPct: paidIn > 0 && !incomplete ? (result / paidIn) * 100 : null, paidIn, xirr: incomplete ? null : xirr(flows), incomplete, parts, cash,
    untracked, untrackedAccounts: [...new Set(rep.map(r => r.account))],
    transfers: checkTransfers(engine.cash.filter(e => e.type === 'TRANSFER'), keep) }
}
