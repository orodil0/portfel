/**
 * Opakowania IKE / IKZE / OKI: limity wpłat i korzyść podatkowa.
 * Stawki i limity w jednym miejscu – weryfikuj co roku (VERIFIED).
 * To szacunek, nie doradztwo podatkowe.
 */
import type { Wrapper } from './types'
import { RATE, type TaxEngine } from './tax'

export const VERIFIED = '2026-12-15'
export const SOURCES = [
  ['Parkiet – limity IKZE 2027', 'https://www.parkiet.com/emerytura/art45429991-limit-ikze-2027'],
  ['finwire – limity IKE 2027', 'https://finwire.pl/artykuly/limit-ike-ikze-oipe-2027-30099-zl-12039-60-zl-wzrost-6-5-proc'],
  ['SII – limity 2024/2025', 'https://www.sii.org.pl/17810/analizy/newsroom/limity-wplat-2025-r-ike-ikze-oipe-ppe.html'],
  ['SII – OKI pytania i odpowiedzi', 'https://www.sii.org.pl/19258/edukacja/abc-inwestora/osobiste-konto-inwestycyjne-oki-bez-tajemnic-najwazniejsze-pytania-i-odpowiedzi-dla-inwestorow-poradnik.html'],
] as const

/** Roczne limity wpłat (zł). IKZE_JDG = osoby prowadzące działalność. */
export const LIMITS: Record<number, { IKE: number; IKZE: number; IKZE_JDG: number }> = {
  2024: { IKE: 23472, IKZE: 9388.8, IKZE_JDG: 14083.2 },
  2025: { IKE: 26019, IKZE: 10407.6, IKZE_JDG: 15611.4 },
  2026: { IKE: 28260, IKZE: 11304, IKZE_JDG: 16956 },
  2027: { IKE: 30099, IKZE: 12039.6, IKZE_JDG: 18059.4 },
}

/** OKI od 1.01.2027: zwolnienie do średniej wartości 100 tys. zł (w tym 25 tys. część bezpieczna), ponad – podatek od wartości. */
export const OKI = { from: 2027, exemptAvg: 100_000, safeAvg: 25_000, assetTax: { 2027: 0.0085 } as Record<number, number> }

/** Stawki do wyliczenia zwrotu z IKZE (odliczenie od dochodu lub przychodu na ryczałcie). */
export const PIT_RATES: [string, number][] = [
  ['Ryczałt 2%', 0.02], ['Ryczałt 3%', 0.03], ['Ryczałt 5,5%', 0.055], ['Ryczałt 8,5%', 0.085], ['Ryczałt 10%', 0.10],
  ['Skala lub ryczałt 12%', 0.12], ['Ryczałt 14%', 0.14], ['Ryczałt 15%', 0.15], ['Ryczałt 17%', 0.17],
  ['Liniowy 19%', 0.19], ['Skala 32%', 0.32],
]
export const IKZE_EXIT = 0.10

export const WRAPPED: Wrapper[] = ['IKE', 'IKZE', 'OKI']

export function limitFor(w: Wrapper, year: number, jdg: boolean): number | null {
  if (w === 'OKI') return null // OKI nie ma limitu wpłat, tylko limit zwolnionej wartości
  const l = LIMITS[year]
  if (!l) return null
  return w === 'IKE' ? l.IKE : jdg ? l.IKZE_JDG : l.IKZE
}

export interface LimitRow { wrapper: Wrapper; year: number; paid: number; limit: number | null; left: number | null; over: number }

/** 5a. Wpłaty w roku na rachunki danego opakowania wobec limitu. Wypłaty nie przywracają limitu. */
export function contributions(engine: TaxEngine, year: number, jdg: boolean): LimitRow[] {
  return WRAPPED.map(w => {
    const paid = engine.cash.filter(e => e.year === year && e.wrapper === w && e.type === 'DEPOSIT').reduce((s, e) => s + e.pln, 0)
    const limit = limitFor(w, year, jdg)
    return { wrapper: w, year, paid, limit, left: limit === null ? null : Math.max(0, limit - paid), over: limit === null ? 0 : Math.max(0, paid - limit) }
  })
}

export interface SavingRow { year: number; sales: number; income: number; ikzeRefund: number; total: number }
export interface Savings { years: SavingRow[]; realized: number; ikzeRefund: number; unrealized: number; ikzeExit: number; ikzeValue: number; net: number }

/**
 * 5b. Ile dały opakowania. `hypo` = ten sam silnik, ale wszystkie rachunki jako zwykłe.
 * - sprzedaże i dywidendy zagraniczne: różnica PIT-38 (hypo − real),
 * - dywidendy krajowe i odsetki na IKE/IKZE/OKI: 19%, które broker pobrałby na zwykłym rachunku,
 * - IKZE: zwrot podatku z odliczenia wpłat po stawce `pitRate`,
 * - niezrealizowane: 19% od dodatnich zysków IKE/OKI; IKZE: 10% od wartości przy wypłacie (koszt).
 */
export function savings(real: TaxEngine, hypo: TaxEngine, pitRate: number, holdings: { wrapper: string; value: number | null; gain: number | null }[]): Savings {
  const ys = new Set<number>()
  for (const s of real.sales) if (s.wrapper !== 'Zwykły') ys.add(s.year)
  for (const e of real.cash) if (e.wrapper !== 'Zwykły') ys.add(e.year)
  const years = [...ys].sort((a, b) => a - b).map(year => {
    const sales = Math.max(0, hypo.pit38(year).taxTotal - real.pit38(year).taxTotal)
    const wrappedCash = real.cash.filter(e => e.year === year && e.wrapper !== 'Zwykły')
    const domesticDiv = hypo.dividends(year).filter(d => d.domestic && real.wrapper(d.account) !== 'Zwykły').reduce((s, d) => s + d.gross, 0)
    const interest = wrappedCash.filter(e => e.type === 'INTEREST').reduce((s, e) => s + e.pln, 0)
    const income = RATE * (domesticDiv + Math.max(0, interest))
    const ikzeRefund = pitRate * wrappedCash.filter(e => e.wrapper === 'IKZE' && e.type === 'DEPOSIT').reduce((s, e) => s + e.pln, 0)
    return { year, sales, income, ikzeRefund, total: sales + income + ikzeRefund }
  })
  const realized = years.reduce((s, y) => s + y.sales + y.income, 0)
  const ikzeRefund = years.reduce((s, y) => s + y.ikzeRefund, 0)
  const unrealized = RATE * holdings.filter(h => (h.wrapper === 'IKE' || h.wrapper === 'OKI') && (h.gain ?? 0) > 0).reduce((s, h) => s + h.gain!, 0)
  const ikzeValue = holdings.filter(h => h.wrapper === 'IKZE').reduce((s, h) => s + (h.value ?? 0), 0)
  const ikzeExit = IKZE_EXIT * ikzeValue
  return { years, realized, ikzeRefund, unrealized, ikzeExit, ikzeValue, net: realized + ikzeRefund + unrealized - ikzeExit }
}

/** Te same rachunki, ale wszystkie jako zwykłe – do policzenia podatku „gdyby nie opakowanie”. */
export function asTaxable<A extends { wrapper: Wrapper }>(accounts: Map<string, A>): Map<string, A> {
  return new Map([...accounts].map(([k, a]) => [k, { ...a, wrapper: 'Zwykły' as Wrapper }]))
}
