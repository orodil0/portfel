/**
 * Opakowania IKE / IKZE / OKI: limity wpłat i korzyść podatkowa.
 * Stawki i limity w jednym miejscu – weryfikuj co roku (VERIFIED).
 * To szacunek, nie doradztwo podatkowe.
 */
import type { Wrapper } from './types'
import { RATE, type TaxEngine } from './tax'

export const VERIFIED = '2026-12-15'
export const SOURCES = [
  ['Ministerstwo Finansów – ulga na IKZE (podatki.gov.pl)', 'https://podatki.gov.pl/ulgi-i-odliczenia/ulga-na-ikze-pit'],
  ['Monitor Polski 2026 – limit IKE 2027', 'https://eli.gov.pl/api/acts/MP/2026/1081/text/O/M20261081.pdf'],
  ['Monitor Polski 2026 – limit IKZE 2027', 'https://monitorpolski.gov.pl/M2026000106201.pdf'],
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

export interface LimitRow { wrapper: Wrapper; year: number; paid: number; limit: number | null; left: number | null; over: number
  /** Wpłaty z historii operacji (bez bilansu otwarcia). */
  imported: number
  /** Kwota wpisana ręcznie – zastępuje wpłaty z historii w tym roku. */
  manual?: number }

/** Ręcznie wpisane wpłaty w roku na dane opakowanie: klucz „IKE|2026” → zł. */
export type ManualPaid = Record<string, number>
export const paidKey = (w: Wrapper, year: number) => `${w}|${year}`

/** Wpłaty z historii: operacje „Wpłata” na rachunkach danego opakowania; bilans otwarcia to nie wpłata. */
export function importedPaid(engine: TaxEngine, w: Wrapper, year: number) {
  return engine.cash.filter(e => e.year === year && e.wrapper === w && e.type === 'DEPOSIT' && e.source !== 'opening').reduce((s, e) => s + e.pln, 0)
}

/** 5a. Wpłaty w roku na rachunki danego opakowania wobec limitu. Wypłaty nie przywracają limitu. */
export function contributions(engine: TaxEngine, year: number, jdg: boolean, manual: ManualPaid = {}): LimitRow[] {
  return WRAPPED.map(w => {
    const imported = importedPaid(engine, w, year)
    const m = manual[paidKey(w, year)]
    const paid = m ?? imported
    const limit = limitFor(w, year, jdg)
    return { wrapper: w, year, paid, imported, ...(m !== undefined ? { manual: m } : {}), limit, left: limit === null ? null : Math.max(0, limit - paid), over: limit === null ? 0 : Math.max(0, paid - limit) }
  })
}

export interface SavingRow { year: number; sales: number; income: number; ikzeRefund: number; total: number
  /** Wpłaty na IKZE w roku i ich część mieszcząca się w limicie – tylko ona daje odliczenie (#60). */
  ikzePaid: number; ikzeDeductible: number }
export interface Savings { years: SavingRow[]; realized: number; ikzeRefund: number; unrealized: number; ikzeExit: number; ikzeValue: number; net: number }

/**
 * 5b. Ile dały opakowania. `hypo` = ten sam silnik, ale wszystkie rachunki jako zwykłe.
 * - sprzedaże i dywidendy zagraniczne: różnica PIT-38 (hypo − real),
 * - dywidendy krajowe i odsetki na IKE/IKZE/OKI: 19%, które broker pobrałby na zwykłym rachunku,
 * - IKZE: zwrot podatku z odliczenia wpłat po stawce `pitRate` – najwyżej od limitu roku (`jdg` = limit dla działalności);
 *   to górna granica przy wystarczającym dochodzie, a status `jdg` z ustawień stosujemy do wszystkich lat,
 * - niezrealizowane: 19% od dodatnich zysków IKE/OKI; IKZE: 10% od wartości przy wypłacie (koszt).
 */
export function savings(real: TaxEngine, hypo: TaxEngine, pitRate: number, holdings: { wrapper: string; value: number | null; gain: number | null }[], manual: ManualPaid = {}, jdg = false): Savings {
  const ys = new Set<number>()
  for (const s of real.sales) if (s.wrapper !== 'Zwykły') ys.add(s.year)
  for (const e of real.cash) if (e.wrapper !== 'Zwykły') ys.add(e.year)
  for (const k of Object.keys(manual)) if (k.startsWith('IKZE|')) ys.add(+k.slice(5))
  const years = [...ys].sort((a, b) => a - b).map(year => {
    const sales = Math.max(0, hypo.pit38(year).taxTotal - real.pit38(year).taxTotal)
    const wrappedCash = real.cash.filter(e => e.year === year && e.wrapper !== 'Zwykły')
    // źródło niepotwierdzone (wypłata w zł bez przesłanek) liczymy jak krajowe: na zwykłym rachunku i tak obciążałoby ją do 19%
    const domesticDiv = hypo.dividends(year).filter(d => d.source !== 'zagranica' && real.wrapper(d.account) !== 'Zwykły').reduce((s, d) => s + d.gross, 0)
    const interest = wrappedCash.filter(e => e.type === 'INTEREST').reduce((s, e) => s + e.pln, 0)
    const income = RATE * (domesticDiv + Math.max(0, interest))
    // odliczenie tylko do rocznego limitu (zwykłego albo dla działalności); wpis o wpłatach zostaje bez zmian
    const ikzePaid = manual[paidKey('IKZE', year)] ?? importedPaid(real, 'IKZE', year)
    const ikzeDeductible = Math.max(0, Math.min(ikzePaid, limitFor('IKZE', year, jdg) ?? ikzePaid))
    const ikzeRefund = pitRate * ikzeDeductible
    return { year, sales, income, ikzeRefund, ikzePaid, ikzeDeductible, total: sales + income + ikzeRefund }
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

/* ------------------------------------------------------------------ 5d. kwalifikacja do OKI */
export type OkiKind = 'inwestycyjne' | 'bezpieczne' | 'niekwalifikowane'
/**
 * Propozycja na podstawie klasyfikacji: polskie papiery w PLN = kwalifikowane, obligacje oszczędnościowe = część bezpieczna.
 * Ustawa wymaga spółki z kapitałem w PLN lub funduszu z ≥70% takich aktywów – użytkownik może to nadpisać.
 */
export function okiKind(cls: { assetClass: string; region: string; exposure: string }, override?: OkiKind): OkiKind {
  if (override) return override
  if (cls.assetClass === 'Obligacje skarbowe PL') return 'bezpieczne'
  return cls.region === 'Polska' && cls.exposure === 'PLN' ? 'inwestycyjne' : 'niekwalifikowane'
}

/**
 * Roczny podatek OKI od średniej wartości. Założenie ostrożne: aktywa niekwalifikowane płacą od całej wartości
 * (przepisy opisywane niejednoznacznie), kwalifikowane – od nadwyżki ponad limity.
 */
export function okiTax(avg: { inwestycyjne: number; bezpieczne: number; niekwalifikowane: number }, rate = OKI.assetTax[OKI.from]) {
  // art. 26: zwolnienie części bezpiecznej do 25 tys. zł, części inwestycyjnej do reszty łącznego limitu 100 tys. zł.
  // Nadwyżka części bezpiecznej NIE korzysta z wolnego limitu części inwestycyjnej (#59).
  const safeIn = Math.min(Math.max(0, avg.bezpieczne), OKI.safeAvg)
  const invIn = Math.min(Math.max(0, avg.inwestycyjne), OKI.exemptAvg - safeIn)
  const base = (avg.bezpieczne - safeIn) + (avg.inwestycyjne - invIn) + avg.niekwalifikowane
  return { base, tax: base * rate }
}

/* ------------------------------------------------------------------ 5c. kalkulator „co jeśli” */
export interface SimInput {
  amount: number          // kwota do zainwestowania dziś (zł)
  yearly: number          // dopłata na początku każdego kolejnego roku (zł)
  years: number
  ret: number             // oczekiwany wzrost ceny rocznie, np. 0.06
  div: number             // stopa dywidendy rocznie, np. 0.02 (reinwestowana)
  pitRate: number         // stawka do zwrotu z IKZE
  okiQualified: boolean   // czy aktywo kwalifikuje się do zwolnienia w OKI
  exitTaxNow: number      // podatek przy sprzedaży pozycji ze zwykłego rachunku, żeby ją przenieść (zł)
}
export interface SimRow { wrapper: Wrapper; net: number; tax: number; note: string }

/** Zwykły rachunek: dywidendy −19% co roku, zysk ceny opodatkowany przy sprzedaży na końcu. Zwraca wartość netto i podatek. */
function taxable(start: number, yearly: number, i: SimInput) {
  let v = start, basis = start, tax = 0
  for (let y = 0; y < i.years; y++) {
    if (y > 0) { v += yearly; basis += yearly }
    const d = v * i.div, t = RATE * d
    v = v * (1 + i.ret) + d - t; basis += d - t; tax += t
  }
  const exit = RATE * Math.max(0, v - basis)
  return { net: v - exit, tax: tax + exit }
}

/** Opakowanie bez podatku w trakcie; `drag` = podatek od wartości w danym roku (OKI). */
function sheltered(start: number, yearly: number, i: SimInput, drag: (avg: number) => number = () => 0) {
  let v = start, tax = 0
  for (let y = 0; y < i.years; y++) {
    if (y > 0) v += yearly
    const nv = v * (1 + i.ret + i.div), t = drag((v + nv) / 2)
    v = nv - t; tax += t
  }
  return { v, tax }
}

/** Wartość netto po `years` latach, po podatkach przy wypłacie. Model uproszczony: stały zwrot, bez kosztów i inflacji. */
export function simulate(i: SimInput): SimRow[] {
  const start = i.amount - i.exitTaxNow
  const z = taxable(i.amount, i.yearly, i)
  const ike = sheltered(start, i.yearly, i)
  const ikze = sheltered(start, i.yearly, i)
  const refund = taxable(i.pitRate * start, i.pitRate * i.yearly, i)
  const rate = OKI.assetTax[OKI.from]
  const oki = sheltered(start, i.yearly, i, avg => rate * (i.okiQualified ? Math.max(0, avg - OKI.exemptAvg) : avg))
  const pctTxt = (x: number) => String(+(x * 100).toFixed(2)).replace('.', ',') + '%'
  return [
    { wrapper: 'Zwykły', net: z.net, tax: z.tax, note: 'Belka od dywidend co roku i od zysku przy sprzedaży' },
    { wrapper: 'IKE', net: ike.v, tax: i.exitTaxNow, note: 'bez podatku przy wypłacie po 60. roku życia' },
    { wrapper: 'IKZE', net: ikze.v * (1 - IKZE_EXIT) + refund.net, tax: i.exitTaxNow + IKZE_EXIT * ikze.v + refund.tax - i.pitRate * (start + i.yearly * Math.max(0, i.years - 1)),
      note: `zwrot ${pctTxt(i.pitRate)} od wpłat inwestowany na zwykłym rachunku; 10% przy wypłacie po 65. roku życia` },
    { wrapper: 'OKI', net: oki.v, tax: i.exitTaxNow + oki.tax,
      note: i.okiQualified ? `bez Belki; ${pctTxt(rate)} od średniej wartości ponad ${OKI.exemptAvg / 1000} tys. zł` : `aktywo niekwalifikowane: ${pctTxt(rate)} wartości co roku (założenie ostrożne)` },
  ]
}

/* ------------------------------------------------------------------ 5e. kolejność wpłat */
export interface Allocation { wrapper: Wrapper; amount: number; why: string }
/** Rozdziela roczną kwotę: IKZE → IKE → OKI (część polska, do wolnego limitu) → zwykły. */
export function allocate(total: number, year: number, jdg: boolean, paid: Partial<Record<Wrapper, number>>, plShare: number, okiValue: number): Allocation[] {
  const out: Allocation[] = []
  let left = Math.max(0, total)
  const take = (w: Wrapper, cap: number, why: string) => { const a = Math.max(0, Math.min(left, cap)); if (a > 0.5) { out.push({ wrapper: w, amount: a, why }); left -= a } }
  take('IKZE', (limitFor('IKZE', year, jdg) ?? 0) - (paid.IKZE ?? 0), 'zwrot podatku od razu, 10% przy wypłacie')
  take('IKE', (limitFor('IKE', year, jdg) ?? 0) - (paid.IKE ?? 0), 'brak podatku przy wypłacie po 60. roku życia')
  if (year >= OKI.from) take('OKI', Math.min(left * plShare, OKI.exemptAvg - okiValue), 'polskie aktywa bez Belki, wypłata w każdej chwili')
  take('Zwykły', left, 'reszta; straty można odliczać od zysków')
  return out
}
