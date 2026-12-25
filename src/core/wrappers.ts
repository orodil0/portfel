/**
 * Opakowania IKE / IKZE / OKI: limity wpłat i korzyść podatkowa.
 * Stawki i limity w jednym miejscu – weryfikuj co roku (VERIFIED).
 * To szacunek, nie doradztwo podatkowe.
 */
import type { Wrapper } from './types'
import { RATE, type TaxEngine } from './tax'
import { checkTransfers, pairingEffect } from './transfers'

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
  // A14: lata 2019–2023 = 3× (IKE), 1,2× (IKZE) i od 2021 r. 1,8× (IKZE, działalność) prognozowanego przeciętnego wynagrodzenia;
  // przed 2021 r. nie było osobnego limitu IKZE dla działalności – obowiązywał zwykły.
  2019: { IKE: 14295, IKZE: 5718, IKZE_JDG: 5718 },
  2020: { IKE: 15681, IKZE: 6272.4, IKZE_JDG: 6272.4 },
  2021: { IKE: 15777, IKZE: 6310.8, IKZE_JDG: 9466.2 },
  2022: { IKE: 17766, IKZE: 7106.4, IKZE_JDG: 10659.6 },
  2023: { IKE: 20805, IKZE: 8322, IKZE_JDG: 12483 },
  2024: { IKE: 23472, IKZE: 9388.8, IKZE_JDG: 14083.2 },
  2025: { IKE: 26019, IKZE: 10407.6, IKZE_JDG: 15611.4 },
  2026: { IKE: 28260, IKZE: 11304, IKZE_JDG: 16956 },
  2027: { IKE: 30099, IKZE: 12039.6, IKZE_JDG: 18059.4 },
}

/** OKI od 1.01.2027: zwolnienie do średniej wartości 100 tys. zł (w tym 25 tys. część bezpieczna), ponad – podatek od wartości. */
export const OKI = { from: 2027, exemptAvg: 100_000, safeAvg: 25_000,
  /** A17: stawka podatku od wartości ponad limit – 2027 r. stała; od 2028 r. 19% stopy referencyjnej NBP z 31.10 roku poprzedniego, nie mniej niż 0,1%. */
  firstRate: 0.0085, refShare: 0.19, minRate: 0.001,
  /** Stopa referencyjna NBP przyjmowana w symulacjach (użytkownik może ją zmienić – ustawienie `okiRefRate`) i dzień jej sprawdzenia. */
  refRate: 0.0375, refVerified: '2026-12-23' }
/** A17: stawka podatku OKI od wartości ponad limit w danym roku. `refRate` – stopa referencyjna NBP z 31.10 roku poprzedniego (ułamek, np. 0,0525). */
export function okiRate(year: number, refRate: number = OKI.refRate): number {
  return year <= OKI.from ? OKI.firstRate : Math.max(OKI.minRate, OKI.refShare * Math.max(0, refRate))
}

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
  /** Wykorzystanie limitu z historii operacji (bez bilansu otwarcia): wpłaty, przelewy przychodzące bez decyzji albo uznane za wpłatę, minus zwroty nadpłaty. */
  imported: number
  /** A14: przelewy przychodzące bez klasyfikacji – liczone do wykorzystania limitu (ostrożnie), ale nie do odliczenia z IKZE. */
  pending: number; pendingAmount: number
  /** Kwota wpisana ręcznie – zastępuje wpłaty z historii w tym roku. */
  manual?: number }

/** Ręcznie wpisane wpłaty w roku na dane opakowanie: klucz „IKE|2026” → zł. */
export type ManualPaid = Record<string, number>
export const paidKey = (w: Wrapper, year: number) => `${w}|${year}`

/**
 * A14: decyzje przy operacjach na rachunkach IKE/IKZE, zapisane poza wpisem (klucz operacji → oznaczenie):
 * przelew przychodzący to „wpłata” (wlicza się do limitu) albo „przeniesienie” z innej instytucji (nie wlicza się);
 * wypłata może być oznaczona jako „zwrot nadpłaty” – obniża wykorzystanie limitu.
 */
export type FlowMark = 'wpłata' | 'przeniesienie' | 'zwrot nadpłaty'
export type FlowMarks = Record<string, FlowMark>
export interface WrapperFlow { key: string; date: string; account: string; label: string; pln: number; kind: 'przelew' | 'wypłata'; mark?: FlowMark
  /** #195: przelew ma zapisaną decyzję, a po jej zdjęciu dobieranie par połączyłoby go z wypływem z innego rachunku tego opakowania.
   *  `lost` – wpływy, które straciłyby wtedy parę i czekałyby na potwierdzenie. Tylko informacja do sprawdzenia przez użytkownika. */
  pair?: FlowSide & { lost: FlowSide[] } }
export interface FlowSide { date: string; label: string; pln: number }

/**
 * Przelewy przychodzące i wypłaty na rachunkach danego opakowania w roku. Przelew między dwoma rachunkami tego samego opakowania
 * (np. podkonta walutowe jednego IKE) nie jest wpłatą z zewnątrz i nie wymaga decyzji – pomijamy stronę, która ma parę w tym zbiorze.
 * #195: zapisana decyzja („wpłata” albo „przeniesienie”) ma pierwszeństwo przed podpowiedzią pary – taki przelew nie bierze udziału
 * w dobieraniu par i zawsze jest na liście; możliwa para jest tylko wskazywana (`pair`).
 */
export function wrapperFlows(engine: TaxEngine, w: Wrapper, year: number, marks: FlowMarks = {}): WrapperFlow[] {
  const inside = engine.cash.filter(e => e.wrapper === w)
  const decided = (e: { type: string; amount: number; key?: string }) => { const m = e.type === 'TRANSFER' && e.amount > 0 && e.key ? marks[e.key] : undefined; return m === 'wpłata' || m === 'przeniesienie' ? m : undefined }
  const leg = (e: { account: string; date: string; currency: string; amount: number; pln: number }) => ({ account: e.account, date: e.date, currency: e.currency, amount: e.amount, pln: e.pln })
  const all = checkTransfers(inside.filter(e => e.type === 'TRANSFER' && !decided(e)).map(leg), () => true).lone
  const lone = all.filter(l => l.amount > 0)
  const isLone = (e: { account: string; date: string; amount: number; currency: string }) => { const i = lone.findIndex(l => l.account === e.account && l.date === e.date && l.amount === e.amount && l.currency === e.currency); if (i < 0) return false; lone.splice(i, 1); return true }
  const out: WrapperFlow[] = []
  for (const e of inside) {
    if (e.year !== year || !e.key) continue
    const mark = marks[e.key], base = { key: e.key, date: e.date, account: e.account, label: engine.label(e.account), pln: Math.abs(e.pln) }
    const kept = decided(e)
    if (kept) {
      const legs = inside.filter(x => x.type === 'TRANSFER' && (!decided(x) || x === e))
      const { out: o, lost } = pairingEffect(legs, legs.indexOf(e))
      const side = (x: typeof legs[number]): FlowSide => ({ date: x.date, label: engine.label(x.account), pln: Math.abs(x.pln) })
      out.push({ ...base, kind: 'przelew', mark: kept, ...(o ? { pair: { ...side(o), lost: lost.map(side) } } : {}) })
    }
    else if (e.type === 'TRANSFER' && e.amount > 0 && isLone(e)) out.push({ ...base, kind: 'przelew' })
    else if (e.type === 'WITHDRAWAL' && e.amount < 0) out.push({ ...base, kind: 'wypłata', ...(mark === 'zwrot nadpłaty' ? { mark } : {}) })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

/** Wpłaty z historii w roku: wykorzystanie limitu (`used`) i podstawa odliczenia z IKZE (`deductible`). Bilans otwarcia to nie wpłata; wpłata ujemna (dane sprzed kontroli A01) nie obniża wykorzystania. */
export function paidDetail(engine: TaxEngine, w: Wrapper, year: number, marks: FlowMarks = {}) {
  const deposits = engine.cash.filter(e => e.year === year && e.wrapper === w && e.type === 'DEPOSIT' && e.source !== 'opening' && e.pln > 0).reduce((s, e) => s + e.pln, 0)
  // OKI nie ma limitu wpłat
  const flows = w === 'OKI' ? [] : wrapperFlows(engine, w, year, marks), sum = (f: WrapperFlow[]) => f.reduce((s, x) => s + x.pln, 0)
  const waiting = flows.filter(f => f.kind === 'przelew' && !f.mark)
  const counted = sum(flows.filter(f => f.mark === 'wpłata')), refunds = sum(flows.filter(f => f.mark === 'zwrot nadpłaty')), pendingAmount = sum(waiting)
  return { used: Math.max(0, deposits + counted + pendingAmount - refunds), deductible: Math.max(0, deposits + counted - refunds), pending: waiting.length, pendingAmount }
}

export interface ContributionFlow { date: string; account: string; pln: number
  kind: 'wpłata' | 'przelew' | 'przeniesienie' | 'zwrot nadpłaty' | 'wypłata'
  /** Ile operacja zmienia wykorzystanie limitu: +kwota, −kwota (zwrot nadpłaty) albo 0. */
  counted: number
  /** Przelew przychodzący bez decyzji: liczony ostrożnie jako wpłata. */
  undecided: boolean }
/**
 * Pojedyncze operacje stojące za `paidDetail` na wszystkich rachunkach IKE albo IKZE, od najstarszej. Te same reguły:
 * suma `counted` w roku, nie mniej niż 0, równa się wykorzystaniu limitu z historii. Wypłata i przeniesienie są na liście z zerem.
 */
export function contributionFlows(engine: TaxEngine, w: 'IKE' | 'IKZE', marks: FlowMarks = {}): ContributionFlow[] {
  const inside = engine.cash.filter(e => e.wrapper === w)
  const out: ContributionFlow[] = inside.filter(e => e.type === 'DEPOSIT' && e.source !== 'opening' && e.pln > 0)
    .map(e => ({ date: e.date, account: e.account, pln: e.pln, kind: 'wpłata', counted: e.pln, undecided: false }))
  for (const year of new Set(inside.map(e => e.year))) for (const f of wrapperFlows(engine, w, year, marks)) {
    const base = { date: f.date, account: f.account, pln: f.pln, undecided: f.kind === 'przelew' && !f.mark }
    if (f.kind === 'przelew') out.push({ ...base, kind: f.mark === 'przeniesienie' ? 'przeniesienie' : 'przelew', counted: f.mark === 'przeniesienie' ? 0 : f.pln })
    else out.push({ ...base, kind: f.mark === 'zwrot nadpłaty' ? 'zwrot nadpłaty' : 'wypłata', counted: f.mark === 'zwrot nadpłaty' ? -f.pln : 0 })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

/** Wykorzystanie limitu z historii operacji. */
export function importedPaid(engine: TaxEngine, w: Wrapper, year: number, marks: FlowMarks = {}) {
  return paidDetail(engine, w, year, marks).used
}

/** 5a. Wpłaty w roku na rachunki danego opakowania wobec limitu. Wypłaty nie przywracają limitu – poza oznaczonym zwrotem nadpłaty. */
export function contributions(engine: TaxEngine, year: number, jdg: boolean, manual: ManualPaid = {}, marks: FlowMarks = {}): LimitRow[] {
  return WRAPPED.map(w => {
    const d = paidDetail(engine, w, year, marks), imported = d.used
    const m = manual[paidKey(w, year)]
    const paid = m ?? imported
    const limit = limitFor(w, year, jdg)
    return { wrapper: w, year, paid, imported, pending: m === undefined ? d.pending : 0, pendingAmount: m === undefined ? d.pendingAmount : 0, ...(m !== undefined ? { manual: m } : {}), limit, left: limit === null ? null : Math.max(0, limit - paid), over: limit === null ? 0 : Math.max(0, paid - limit) }
  })
}

export interface SavingRow { year: number; sales: number; income: number; ikzeRefund: number; total: number
  /** Wpłaty na IKZE w roku i ich część mieszcząca się w limicie – tylko ona daje odliczenie (#60). */
  ikzePaid: number; ikzeDeductible: number
  /** A14: w aplikacji nie ma limitu IKZE dla tego roku – zwrot nie jest liczony. */
  noLimit?: boolean }
export interface Savings { years: SavingRow[]; realized: number; ikzeRefund: number
  /** A15: symulacja – podatek, gdyby sprzedać wszystko dziś na zwykłym rachunku: 19% od zysku netto IKE i osobno OKI (strata jednego nie obniża drugiego), nie mniej niż 0. */
  unrealized: number
  /** A15: pozycje IKE/OKI bez wyceny – pominięte w `unrealized`. */
  unpriced: number
  ikzeExit: number; ikzeValue: number; net: number }

/**
 * 5b. Ile dały opakowania. `hypo` = ten sam silnik, ale wszystkie rachunki jako zwykłe.
 * - sprzedaże i dywidendy zagraniczne: różnica PIT-38 (hypo − real),
 * - dywidendy krajowe i odsetki na IKE/IKZE/OKI: 19%, które broker pobrałby na zwykłym rachunku,
 * - IKZE: zwrot podatku z odliczenia wpłat po stawce `pitRate` – najwyżej od limitu roku (`jdg` = limit dla działalności);
 *   rok bez limitu w aplikacji nie daje zwrotu (A14); przelew przychodzący bez decyzji nie jest odliczany;
 *   to górna granica przy wystarczającym dochodzie, a status `jdg` z ustawień stosujemy do wszystkich lat,
 * - niezrealizowane (A15): 19% od zysku NETTO pozycji z wyceną, liczonego osobno dla IKE i dla OKI, nie mniej niż 0
 *   (na zwykłym rachunku strata jednej pozycji obniżyłaby podatek od zysku drugiej); IKZE: 10% od wartości przy wypłacie (koszt).
 */
export function savings(real: TaxEngine, hypo: TaxEngine, pitRate: number, holdings: { wrapper: string; value: number | null; gain: number | null }[], manual: ManualPaid = {}, jdg = false, marks: FlowMarks = {}): Savings {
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
    const ikzePaid = manual[paidKey('IKZE', year)] ?? paidDetail(real, 'IKZE', year, marks).deductible
    const limit = limitFor('IKZE', year, jdg)
    const ikzeDeductible = limit === null ? 0 : Math.max(0, Math.min(ikzePaid, limit))
    const ikzeRefund = pitRate * ikzeDeductible
    return { year, sales, income, ikzeRefund, ikzePaid, ikzeDeductible, total: sales + income + ikzeRefund, ...(limit === null && ikzePaid > 0 ? { noLimit: true } : {}) }
  })
  const realized = years.reduce((s, y) => s + y.sales + y.income, 0)
  const ikzeRefund = years.reduce((s, y) => s + y.ikzeRefund, 0)
  const sheltered = holdings.filter(h => h.wrapper === 'IKE' || h.wrapper === 'OKI')
  const unrealized = RATE * (['IKE', 'OKI'] as const).reduce((s, w) => s + Math.max(0, sheltered.filter(h => h.wrapper === w && h.gain !== null).reduce((x, h) => x + h.gain!, 0)), 0)
  const unpriced = sheltered.filter(h => h.gain === null).length
  const ikzeValue = holdings.filter(h => h.wrapper === 'IKZE').reduce((s, h) => s + (h.value ?? 0), 0)
  const ikzeExit = IKZE_EXIT * ikzeValue
  return { years, realized, ikzeRefund, unrealized, unpriced, ikzeExit, ikzeValue, net: realized + ikzeRefund + unrealized - ikzeExit }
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
export function okiTax(avg: { inwestycyjne: number; bezpieczne: number; niekwalifikowane: number }, rate = OKI.firstRate) {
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
  /** A17: obecna wartość OKI (zł) – zajmuje limit 100 tys. zł przed symulowaną kwotą; przyjęta jako stała przez cały horyzont. */
  okiNow?: number
  /** A17: stopa referencyjna NBP (ułamek) do stawki OKI od 2028 r. – stała przez cały horyzont. */
  refRate?: number
  /** A17: rok kalendarzowy pierwszego roku symulacji (stawka OKI zależy od roku); domyślnie pierwszy rok OKI. */
  startYear?: number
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
function sheltered(start: number, yearly: number, i: SimInput, drag: (avg: number, y: number) => number = () => 0) {
  let v = start, tax = 0
  for (let y = 0; y < i.years; y++) {
    if (y > 0) v += yearly
    const nv = v * (1 + i.ret + i.div), t = drag((v + nv) / 2, y)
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
  const pctTxt = (x: number) => String(+(x * 100).toFixed(4)).replace('.', ',') + '%'
  // A17: stawka zależy od roku; obecna wartość OKI zajmuje limit jako pierwsza, a symulowanej kwocie przypisujemy tylko przyrost podstawy
  const first = Math.max(OKI.from, i.startYear ?? OKI.from), now = Math.max(0, i.okiNow ?? 0), over = (v: number) => Math.max(0, v - OKI.exemptAvg)
  const rateOf = (y: number) => okiRate(first + y, i.refRate)
  const oki = sheltered(start, i.yearly, i, (avg, y) => rateOf(y) * (i.okiQualified ? over(now + avg) - over(now) : avg))
  const span = Math.max(1, i.years), rates = span > 1 && rateOf(0) !== rateOf(1) ? `${pctTxt(rateOf(0))} w ${first} r., potem ${pctTxt(rateOf(1))}` : pctTxt(rateOf(0))
  return [
    { wrapper: 'Zwykły', net: z.net, tax: z.tax, note: 'Belka od dywidend co roku i od zysku przy sprzedaży' },
    { wrapper: 'IKE', net: ike.v, tax: i.exitTaxNow, note: 'bez podatku przy wypłacie po 60. roku życia' },
    { wrapper: 'IKZE', net: ikze.v * (1 - IKZE_EXIT) + refund.net, tax: i.exitTaxNow + IKZE_EXIT * ikze.v + refund.tax - i.pitRate * (start + i.yearly * Math.max(0, i.years - 1)),
      note: `zwrot ${pctTxt(i.pitRate)} od wpłat inwestowany na zwykłym rachunku; 10% przy wypłacie po 65. roku życia` },
    { wrapper: 'OKI', net: oki.v, tax: i.exitTaxNow + oki.tax,
      note: i.okiQualified ? `bez Belki; ${rates} od średniej wartości ponad ${OKI.exemptAvg / 1000} tys. zł${now > 0 ? ' (razem z obecnym OKI)' : ''}` : `aktywo niekwalifikowane: ${rates} wartości co roku (założenie ostrożne)` },
  ]
}

/* ------------------------------------------------------------------ 5e. kolejność wpłat */
export interface Allocation { wrapper: Wrapper; amount: number; why: string }
/** Założenia porównania IKE z IKZE – te same co domyślne w kalkulatorze. */
export const ORDER_ASSUMPTIONS = { amount: 1000, ret: 0.06, div: 0.02, tolerance: 0.005 }
export const RETIRE_YEARS = 20
export interface WrapperOrder { first: 'IKE' | 'IKZE'; ike: number; ikze: number; /** Różnica w przedziale ±0,5% – IKE pierwsze z opisem „różnica pomijalna”. */ negligible: boolean }
/**
 * A06: kolejność IKE i IKZE wynika z symulacji 1 000 zł bez dopłat przy stawce użytkownika i jego horyzoncie:
 * IKZE pierwsze, gdy jego wynik netto jest wyższy o więcej niż 0,5%; inaczej IKE (przy stawce 0 IKZE nie daje zwrotu).
 */
export function wrapperOrder(pitRate: number, years: number): WrapperOrder {
  const a = ORDER_ASSUMPTIONS
  const rows = simulate({ amount: a.amount, yearly: 0, years: Math.max(1, Math.round(years)), ret: a.ret, div: a.div, pitRate: Math.max(0, pitRate), okiQualified: false, exitTaxNow: 0 })
  const ike = rows.find(r => r.wrapper === 'IKE')!.net, ikze = rows.find(r => r.wrapper === 'IKZE')!.net
  const diff = ikze / ike - 1
  return { first: diff > a.tolerance ? 'IKZE' : 'IKE', ike, ikze, negligible: Math.abs(diff) <= a.tolerance }
}
/** Rozdziela roczną kwotę: IKE i IKZE w kolejności z `wrapperOrder` → OKI (część polska, do wolnego limitu) → zwykły. */
export function allocate(total: number, year: number, jdg: boolean, paid: Partial<Record<Wrapper, number>>, plShare: number, okiValue: number, pitRate = 0.19, years = RETIRE_YEARS): Allocation[] {
  const out: Allocation[] = []
  let left = Math.max(0, total)
  const take = (w: Wrapper, cap: number, why: string) => { const a = Math.max(0, Math.min(left, cap)); if (a > 0.5) { out.push({ wrapper: w, amount: a, why }); left -= a } }
  const o = wrapperOrder(pitRate, years)
  const zl = (v: number) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v) + ' zł'
  const rate = String(+(pitRate * 100).toFixed(2)).replace('.', ',') + '%', span = Math.max(1, Math.round(years))
  const cmp = `przy stawce ${rate} i ${span} ${span === 1 ? 'roku' : 'latach'} z 1000 zł: IKE ${zl(o.ike)}, IKZE ${zl(o.ikze)}${o.negligible ? ' – różnica pomijalna' : ''}`
  const ike = () => take('IKE', (limitFor('IKE', year, jdg) ?? 0) - (paid.IKE ?? 0), `brak podatku przy wypłacie po 60. roku życia; ${cmp}`)
  const ikze = () => take('IKZE', (limitFor('IKZE', year, jdg) ?? 0) - (paid.IKZE ?? 0), pitRate > 0 ? `zwrot podatku od razu, 10% przy wypłacie; ${cmp}` : `bez dochodu do odliczenia nie ma zwrotu, a 10% przy wypłacie zostaje; ${cmp}`)
  if (o.first === 'IKZE') { ikze(); ike() } else { ike(); ikze() }
  if (year >= OKI.from) take('OKI', Math.min(left * plShare, OKI.exemptAvg - okiValue), 'polskie aktywa bez Belki, wypłata w każdej chwili')
  take('Zwykły', left, 'reszta; straty można odliczać od zysków')
  return out
}
