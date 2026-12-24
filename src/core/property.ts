/**
 * Nieruchomości (etap M3): własne mieszkanie i pod wynajem. Czysta logika bez bazy i sieci.
 * Wycena domyślna idzie za zmianą średnich cen transakcyjnych m² rynku wtórnego z bazy NBP (kwartalnie, 17 miast):
 * cena zakupu × (średnia w ostatnim kwartale ÷ średnia w kwartale zakupu). To szacunek według średnich – struktura sprzedawanych
 * mieszkań też przesuwa średnią – dlatego wycena wpisana ręcznie zawsze wygrywa.
 * Kwoty wpisu dotyczą całej nieruchomości; udział (współwłasność) przelicza wycenę, koszt i najem na część użytkownika.
 */
import { balanceProblems, fin, isDay, isObj, round2, type Balance } from './wealthCommon'
import { xirr, type CashFlow } from './performance'

/** Kwartalne średnie ceny transakcyjne m² (rynek wtórny) – plik budowany przez GitHub Actions z danych NBP. */
export interface PriceIndex {
  source: string
  /** Dzień zbudowania pliku. */
  updated: string
  /** Kwartały rosnąco, np. „2023Q2”. */
  quarters: string[]
  /** Miasto → średnia cena m² w kolejnych kwartałach (null = brak danych). */
  cities: Record<string, (number | null)[]>
}
/** Siedem największych miast – średnia dla miejscowości spoza bazy. */
export const BIG7 = ['Gdańsk', 'Gdynia', 'Kraków', 'Łódź', 'Poznań', 'Warszawa', 'Wrocław'] as const
/** Miasta w bazie NBP: 16 miast wojewódzkich i Gdynia. */
export const NBP_CITIES = ['Białystok', 'Bydgoszcz', 'Gdańsk', 'Gdynia', 'Katowice', 'Kielce', 'Kraków', 'Lublin', 'Łódź', 'Olsztyn', 'Opole', 'Poznań', 'Rzeszów', 'Szczecin', 'Warszawa', 'Wrocław', 'Zielona Góra'] as const
export const OTHER_CITY = 'inne'

export function indexProblems(v: unknown): string[] {
  if (!isObj(v)) return ['zły format']
  const out: string[] = []
  if (!Array.isArray(v.quarters) || !v.quarters.length || !v.quarters.every(q => typeof q === 'string' && /^\d{4}Q[1-4]$/.test(q))) return ['brak listy kwartałów']
  if ([...v.quarters].sort().join() !== v.quarters.join() || new Set(v.quarters).size !== v.quarters.length) out.push('kwartały nie są rosnące')
  if (!isObj(v.cities) || !Object.keys(v.cities).length) return [...out, 'brak miast']
  for (const [c, xs] of Object.entries(v.cities)) {
    if (!Array.isArray(xs) || xs.length !== v.quarters.length || !xs.every(x => x === null || (fin(x) && x > 0))) out.push(`miasto ${c}: błędna seria cen`)
  }
  return out
}

export const quarterOf = (day: string) => `${day.slice(0, 4)}Q${Math.floor((+day.slice(5, 7) - 1) / 3) + 1}`
export const quarterPl = (q: string) => `${['I', 'II', 'III', 'IV'][+q[5] - 1]} kw. ${q.slice(0, 4)}`

/** Seria cen dla miasta; dla miejscowości spoza bazy – średnia z siedmiu największych miast (tylko kwartały z kompletem danych). */
export function citySeries(ix: PriceIndex, city: string): { series: (number | null)[]; basis: 'miasto' | 'średnia 7 miast' } {
  if (ix.cities[city]) return { series: ix.cities[city], basis: 'miasto' }
  const big = BIG7.map(c => ix.cities[c]).filter(Boolean)
  const series = ix.quarters.map((_, i) => big.length === BIG7.length && big.every(s => s[i] !== null) ? big.reduce((s, x) => s + x[i]!, 0) / big.length : null)
  return { series, basis: 'średnia 7 miast' }
}

export interface RentEntry {
  /** Dzień, od którego obowiązują kwoty. */
  from: string
  /** Miesięczny przychód z najmu (cała nieruchomość); 0 = pustostan. */
  income: number
  /** Miesięczne koszty właściciela: czynsz administracyjny, media, ubezpieczenie. */
  costs: number
}
/** Podatek od najmu: ryczałt najmu prywatnego albo stawka wpisana przez użytkownika (najem w działalności), liczona od dochodu. */
export type RentTax = { mode: 'ryczałt' } | { mode: 'stawka'; rate: number }

export interface Property {
  id: string
  kind: 'property'
  name: string
  /** Miasto z bazy NBP albo „inne”. */
  city: string
  area?: number
  /** Cena zakupu całej nieruchomości. */
  price: number
  bought: string
  /** Koszty zakupu doliczane do kosztu: PCC, notariusz, prowizja, remont. */
  costs: number
  /** Udział w procentach (100 = cała nieruchomość). */
  share: number
  /** Wyceny wpisane ręcznie – ostatnia wygrywa z szacunkiem z indeksu. */
  valuations: Balance[]
  rent: RentEntry[]
  rentTax: RentTax
  /** Mieszkanie „do życia”: formularz i karta nie pytają o najem. Brak pola (starsze wpisy) = pod wynajem. */
  home?: boolean
}

export function propertyProblems(w: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof w.name !== 'string' || !w.name.trim()) out.push('brak nazwy')
  if (typeof w.city !== 'string' || !w.city.trim()) out.push('brak miasta')
  if (w.area !== undefined && !(fin(w.area) && w.area > 0)) out.push('błędna powierzchnia')
  if (!(fin(w.price) && w.price > 0)) out.push('cena zakupu musi być większa od zera')
  if (!isDay(w.bought)) out.push('błędna data zakupu')
  if (!(fin(w.costs) && w.costs >= 0)) out.push('błędne koszty zakupu')
  if (!(fin(w.share) && w.share > 0 && w.share <= 100)) out.push('udział poza zakresem 0–100%')
  out.push(...balanceProblems(w.valuations, 'wycena').map(e => e === 'brak historii sald' ? 'brak listy wycen' : e))
  if (!Array.isArray(w.rent)) out.push('brak historii najmu')
  else {
    const seen = new Set<string>()
    w.rent.forEach((r: unknown, i: number) => {
      if (!isObj(r) || !isDay(r.from) || !(fin(r.income) && r.income >= 0) || !(fin(r.costs) && r.costs >= 0)) { out.push(`najem nr ${i + 1}: błędna data albo kwota`); return }
      if (seen.has(r.from)) out.push(`najem nr ${i + 1}: drugi wpis od dnia ${r.from}`)
      seen.add(r.from)
    })
  }
  if (w.home !== undefined && typeof w.home !== 'boolean') out.push('błędne przeznaczenie')
  const t = w.rentTax
  if (!isObj(t) || !(t.mode === 'ryczałt' || (t.mode === 'stawka' && fin(t.rate) && t.rate >= 0 && t.rate <= 100))) out.push('błędna forma opodatkowania najmu')
  return out
}

export interface Valuation {
  /** Wycena całej nieruchomości. */
  value: number
  method: 'ręczna' | 'indeks' | 'cena zakupu'
  /** Dzień wyceny ręcznej. */
  asOf?: string
  /** Kwartał danych użyty do szacunku i kwartał odniesienia (zakupu). */
  quarter?: string
  baseQuarter?: string
  basis?: 'miasto' | 'średnia 7 miast'
  /** Dlaczego szacunku z indeksu nie ma (wtedy wyceną jest cena zakupu). */
  note?: string
}

/**
 * Wycena na dzień: ostatnia wycena ręczna nie późniejsza niż ten dzień i nie wcześniejsza niż zakup, inaczej szacunek z indeksu, inaczej cena zakupu.
 * Szacunek bierze ostatni kwartał z danymi nie późniejszy niż dzień i kwartał zakupu jako odniesienie.
 */
export function valuation(p: Property, ix: PriceIndex | null, day: string): Valuation {
  let manual: Balance | null = null
  // wycena sprzed dnia zakupu nie dotyczy właściciela – nie zastępuje szacunku (#216)
  for (const v of p.valuations) if (v.date >= p.bought && v.date <= day && (!manual || v.date > manual.date)) manual = v
  if (manual) return { value: manual.amount, method: 'ręczna', asOf: manual.date }
  const fallback = (note: string): Valuation => ({ value: p.price, method: 'cena zakupu', note })
  if (!ix) return fallback('brak danych o cenach')
  const { series, basis } = citySeries(ix, p.city)
  const baseQ = quarterOf(p.bought), bi = ix.quarters.indexOf(baseQ)
  if (bi < 0 || series[bi] === null) return fallback(baseQ > ix.quarters[ix.quarters.length - 1] ? `dane NBP za ${quarterPl(baseQ)} jeszcze się nie ukazały` : `brak danych NBP za kwartał zakupu (${quarterPl(baseQ)})`)
  const lastQ = quarterOf(day)
  let li = -1
  for (let i = ix.quarters.length - 1; i >= bi; i--) if (ix.quarters[i] <= lastQ && series[i] !== null) { li = i; break }
  if (li < 0) return fallback('brak danych o cenach')
  return { value: round2(p.price * series[li]! / series[bi]!), method: 'indeks', quarter: ix.quarters[li], baseQuarter: baseQ, basis }
}

/** Pierwszy dzień, w którym sprzedaż nie podlega już podatkowi 19% (PIT-39): po 5 latach od końca roku zakupu. */
export const taxFreeSaleFrom = (p: Property) => `${+p.bought.slice(0, 4) + 6}-01-01`

/** Ryczałt od najmu prywatnego: 8,5% do 100 000 zł przychodu w roku i 12,5% od nadwyżki (limit na podatnika, łącznie ze wszystkich najmów). */
export const RENT_LIMIT = 100_000
export const rentLumpSum = (income: number) => round2(Math.min(income, RENT_LIMIT) * 0.085 + Math.max(0, income - RENT_LIMIT) * 0.125)

const month = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`
/** Wpis najmu obowiązujący w miesiącu: ostatni z dniem początku nie późniejszym niż 15. dzień tego miesiąca. */
function rentIn(p: Property, ym: string): RentEntry | null {
  let best: RentEntry | null = null
  for (const r of p.rent) if (r.from <= `${ym}-15` && (!best || r.from > best.from)) best = r
  return best
}
/**
 * Pierwszy miesiąc najmu liczony właścicielowi, gdy historia najmu zaczyna się przed zakupem (lokal kupiony z najemcą albo pomyłka w datach);
 * null, gdy sprzeczności nie ma. Miesiąc liczy się, gdy jego 15. dzień nie jest wcześniejszy niż dzień zakupu (#216).
 */
export function rentCountedFrom(p: Property): string | null {
  if (!p.rent.some(r => r.from < p.bought)) return null
  let y = +p.bought.slice(0, 4), m = +p.bought.slice(5, 7)
  if (p.bought.slice(8, 10) > '15' && ++m > 12) { m = 1; y++ }
  return month(y, m)
}
/**
 * Miesiące najmu do dnia `day` (miesiąc liczy się, gdy minął jego 15. dzień), z kwotami przypadającymi na udział użytkownika.
 * Miesiące sprzed zakupu są pomijane: wcześniejsza umowa działa od zakupu, a wynik nie zależy od innych nieruchomości (#216).
 */
export function rentMonths(p: Property, day: string): { ym: string; income: number; costs: number }[] {
  const out: { ym: string; income: number; costs: number }[] = []
  if (!p.rent.length) return out
  const first = [...p.rent].sort((a, b) => a.from.localeCompare(b.from))[0].from
  let y = +first.slice(0, 4), m = +first.slice(5, 7)
  for (let guard = 0; guard < 1200; guard++) {
    const ym = month(y, m)
    if (`${ym}-15` > day) break
    const r = rentIn(p, ym)
    if (r && `${ym}-15` >= p.bought) out.push({ ym, income: round2(r.income * p.share / 100), costs: round2(r.costs * p.share / 100) })
    if (++m > 12) { m = 1; y++ }
  }
  return out
}

export interface RentYear { income: number; costs: number; tax: number; net: number }
/**
 * Najem w roku kalendarzowym dla wszystkich nieruchomości: ryczałt liczony od łącznego przychodu najmów prywatnych (jeden limit 100 000 zł)
 * i rozdzielany na nieruchomości proporcjonalnie do przychodu; stawka własna – od dochodu (przychód minus koszty) danej nieruchomości.
 */
export function rentByYear(items: Property[], year: number, day: string): Map<string, RentYear> {
  const rows = items.map(p => {
    const ms = rentMonths(p, day).filter(x => x.ym.startsWith(String(year)))
    return { p, income: round2(ms.reduce((s, x) => s + x.income, 0)), costs: round2(ms.reduce((s, x) => s + x.costs, 0)) }
  })
  const lumpIncome = rows.filter(r => r.p.rentTax.mode === 'ryczałt').reduce((s, r) => s + r.income, 0), lump = rentLumpSum(lumpIncome)
  const out = new Map<string, RentYear>()
  for (const r of rows) {
    const t = r.p.rentTax
    const tax = t.mode === 'ryczałt' ? (lumpIncome > 0 ? round2(lump * r.income / lumpIncome) : 0) : round2(Math.max(0, r.income - r.costs) * t.rate / 100)
    out.set(r.p.id, { income: r.income, costs: r.costs, tax, net: round2(r.income - r.costs - tax) })
  }
  return out
}

export interface PropertyRow {
  item: Property
  valuation: Valuation
  /** Wycena przypadająca na udział użytkownika. */
  value: number
  /** Koszt (cena i koszty zakupu) przypadający na udział. */
  cost: number
  /** Zmiana wyceny ponad koszt. */
  gain: number
  /** Najem po kosztach i podatku: bieżący rok i narastająco. */
  rentYear: RentYear
  rentNet: number
  /** Wynik nieruchomości = zmiana wyceny ponad koszt + najem netto narastająco. */
  result: number
  /** Roczna stopa zwrotu: zakup jako wpłata, najem netto jako wypłaty, wycena jako wartość końcowa. */
  xirr: number | null
  taxFreeFrom: string
  /** Saldo kredytów zabezpieczonych na tej nieruchomości i wskaźnik LTV (saldo ÷ wycena udziału); null bez kredytu. */
  debt: number
  ltv: number | null
}
export interface PropertiesSummary { rows: PropertyRow[]; value: number; cost: number; result: number; rentYear: RentYear }

/** Zestawienie nieruchomości na dzień. `debtOf` zwraca saldo kredytów (zł) zabezpieczonych na nieruchomości o danym identyfikatorze. */
export function propertiesSummary(all: { kind: string }[], ix: PriceIndex | null, day: string, debtOf: (id: string) => number = () => 0): PropertiesSummary {
  const items = all.filter(w => w.kind === 'property') as Property[]
  const y0 = Math.min(+day.slice(0, 4), ...items.map(p => +p.bought.slice(0, 4))), y1 = +day.slice(0, 4)
  const years = new Map<number, Map<string, RentYear>>()
  for (let y = y0; y <= y1; y++) years.set(y, rentByYear(items, y, day))
  const zero: RentYear = { income: 0, costs: 0, tax: 0, net: 0 }
  const rows = items.map((p): PropertyRow => {
    const v = valuation(p, ix, day), k = p.share / 100
    const value = round2(v.value * k), cost = round2((p.price + p.costs) * k)
    let rentNet = 0
    const flows: CashFlow[] = [{ date: p.bought, amount: -cost }]
    for (const [y, m] of years) {
      const r = m.get(p.id)
      if (!r || (!r.income && !r.costs)) continue
      rentNet += r.net
      // najem netto roku jako jedna wypłata w połowie okresu, w którym trwał (do dnia zestawienia w roku bieżącym)
      const ms = rentMonths(p, day).filter(x => x.ym.startsWith(String(y)))
      flows.push({ date: `${ms[Math.floor(ms.length / 2)].ym}-15`, amount: r.net })
    }
    flows.push({ date: day, amount: value })
    const debt = round2(debtOf(p.id))
    return { item: p, valuation: v, value, cost, gain: round2(value - cost), rentYear: years.get(y1)!.get(p.id) ?? zero, rentNet: round2(rentNet), result: round2(value - cost + rentNet),
      xirr: xirr(flows), taxFreeFrom: taxFreeSaleFrom(p), debt, ltv: debt > 0 && value > 0 ? debt / value : null }
  }).sort((a, b) => b.value - a.value || a.item.name.localeCompare(b.item.name, 'pl'))
  const sum = (f: (r: PropertyRow) => number) => round2(rows.reduce((s, r) => s + f(r), 0))
  return { rows, value: sum(r => r.value), cost: sum(r => r.cost), result: sum(r => r.result),
    rentYear: { income: sum(r => r.rentYear.income), costs: sum(r => r.rentYear.costs), tax: sum(r => r.rentYear.tax), net: sum(r => r.rentYear.net) } }
}
