/**
 * Zobowiązania (etap M2): kredyty i pożyczki z harmonogramem liczonym miesiąc po miesiącu. Czysta logika bez bazy.
 * Rata równa = K × r ÷ (1 − (1 + r)^−n), r = stopa roczna ÷ 12, n = liczba pozostałych rat; po zmianie stopy albo nadpłacie
 * rata liczy się od nowa. Bank może liczyć inaczej (dni, prowizje, ubezpieczenia), dlatego saldo wpisane ręcznie zawsze wygrywa:
 * od jego dnia harmonogram liczy się dalej od wpisanej kwoty. Saldo z dnia raty to stan po tej racie.
 */
import { balanceProblems, dayDiff, fin, isDay, isObj, round2, type Balance } from './wealthCommon'

export const LOAN_TYPES = ['hipoteczny', 'gotówkowy', 'samochodowy', 'limit lub karta', 'prywatna pożyczka'] as const
export type LoanType = typeof LOAN_TYPES[number]
export const INSTALLMENTS = ['równe', 'malejące'] as const
export const OVERPAY_EFFECTS = ['okres', 'rata'] as const

/** Oprocentowanie roczne w procentach obowiązujące od dnia `from`. Stopy zmiennej aplikacja nie pobiera – wpisuje ją użytkownik. */
export interface RateChange { from: string; rate: number }
/** Nadpłata: skraca okres (rata bez zmian) albo obniża ratę (okres bez zmian). */
export interface Overpayment { date: string; amount: number; effect: typeof OVERPAY_EFFECTS[number] }

export interface Loan {
  id: string
  kind: 'loan'
  type: LoanType
  name: string
  currency: string
  /** Kwota w dniu `start`: kwota uruchomienia albo – bez historii – obecne saldo z datą. */
  principal: number
  start: string
  /** Liczba rat miesięcznych od dnia `start`. Brak = zobowiązanie bez harmonogramu (limit, karta): saldo tylko z wpisów ręcznych. */
  months?: number
  /** Historia oprocentowania; pierwsza stopa obowiązuje od początku. */
  rates: RateChange[]
  installments: typeof INSTALLMENTS[number]
  overpayments: Overpayment[]
  /** Salda wpisane ręcznie (np. z wyciągu banku) – wygrywają z wyliczeniem. */
  balances: Balance[]
  /** Identyfikator nieruchomości zabezpieczającej kredyt (wskaźnik LTV). */
  collateral?: string
}

export function loanProblems(w: Record<string, unknown>): string[] {
  const out: string[] = []
  if (!LOAN_TYPES.includes(w.type as LoanType)) out.push('nieznany rodzaj zobowiązania')
  if (typeof w.name !== 'string' || !w.name.trim()) out.push('brak nazwy')
  if (typeof w.currency !== 'string' || !/^[A-Z]{3}$/.test(w.currency)) out.push('błędna waluta')
  if (!(fin(w.principal) && w.principal > 0)) out.push('kwota musi być większa od zera')
  if (!isDay(w.start)) out.push('błędna data uruchomienia')
  if (w.months !== undefined && !(Number.isInteger(w.months) && (w.months as number) >= 1 && (w.months as number) <= 600)) out.push('okres poza zakresem 1–600 miesięcy')
  if (!INSTALLMENTS.includes(w.installments as any)) out.push('nieznany rodzaj rat')
  if (!Array.isArray(w.rates)) out.push('brak historii oprocentowania')
  else {
    if (w.months !== undefined && !w.rates.length) out.push('harmonogram wymaga oprocentowania')
    const seen = new Set<string>()
    w.rates.forEach((r: unknown, i: number) => {
      if (!isObj(r) || !isDay(r.from) || !(fin(r.rate) && r.rate >= 0 && r.rate <= 100)) { out.push(`oprocentowanie nr ${i + 1}: błędna data albo stopa`); return }
      if (seen.has(r.from)) out.push(`oprocentowanie nr ${i + 1}: druga stopa od dnia ${r.from}`)
      seen.add(r.from)
    })
  }
  if (!Array.isArray(w.overpayments)) out.push('brak listy nadpłat')
  else w.overpayments.forEach((o: unknown, i: number) => {
    if (!isObj(o) || !isDay(o.date) || !(fin(o.amount) && o.amount > 0) || !OVERPAY_EFFECTS.includes(o.effect as any)) out.push(`nadpłata nr ${i + 1}: błędna data, kwota albo skutek`)
  })
  out.push(...balanceProblems(w.balances, 'saldo ręczne'))
  if (w.collateral !== undefined && typeof w.collateral !== 'string') out.push('błędne zabezpieczenie')
  return out
}

/** Dzień o `n` miesięcy późniejszy; dzień miesiąca jak w dacie wyjściowej, skrócony do końca krótszego miesiąca (31.01 → 28.02 → 31.03). */
export function addMonths(day: string, n: number): string {
  const y = +day.slice(0, 4), m = +day.slice(5, 7) - 1 + n, d = +day.slice(8, 10)
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate()
  return `${String(yy).padStart(4, '0')}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`
}

/** Rata równa dla salda `k`, stopy miesięcznej `r` (ułamek) i `n` rat. */
export function annuity(k: number, r: number, n: number): number {
  if (n <= 0) return k
  return r === 0 ? k / n : (k * r) / (1 - Math.pow(1 + r, -n))
}

export interface Installment {
  n: number
  date: string
  payment: number
  interest: number
  capital: number
  /** Saldo po zapłaceniu raty. */
  balance: number
  /** Stopa roczna (%) obowiązująca na początku okresu tej raty. */
  rate: number
}
interface Point { date: string; balance: number }
const EPS = 0.005
/** Bezpiecznik: harmonogram nie dłuższy niż 100 lat (także gdy rata nie pokrywa odsetek). */
const MAX_ROWS = 1200

interface Run { rows: Installment[]; points: Point[] }
/**
 * Harmonogram od dnia uruchomienia. Okres raty to miesiąc kalendarzowy od poprzedniej płatności; odsetki za okres = saldo × stopa ÷ 12,
 * a gdy w trakcie okresu zmienia się stopa albo saldo (nadpłata, saldo ręczne), okres dzieli się proporcjonalnie do liczby dni.
 */
function run(loan: Loan): Run {
  const rates = [...loan.rates].sort((a, b) => a.from.localeCompare(b.from))
  const rateAt = (d: string) => { let r = rates[0]?.rate ?? 0; for (const x of rates) if (x.from <= d) r = x.rate; return r }
  type Ev = { date: string; order: number } & ({ set: number } | { over: number; effect: Overpayment['effect'] })
  const events: Ev[] = [
    ...loan.overpayments.filter(o => o.date > loan.start).map(o => ({ date: o.date, order: 0, over: o.amount, effect: o.effect })),
    ...loan.balances.filter(b => b.date >= loan.start).map(b => ({ date: b.date, order: 1, set: b.amount })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
  let K = loan.principal
  const points: Point[] = [{ date: loan.start, balance: K }]
  const rows: Installment[] = []
  let recalc = true, shorten = false
  const apply = (e: Ev) => {
    // saldo z banku równe wyliczonemu niczego nie zmienia (rata nie liczy się od nowa)
    if ('set' in e) { if (Math.abs(e.set - K) > EPS) recalc = true; K = e.set }
    else { K = Math.max(0, round2(K - e.over)); if (e.effect === 'rata') recalc = true; else shorten = true }
    points.push({ date: e.date, balance: K })
  }
  // saldo ręczne z samego dnia uruchomienia zastępuje kwotę startową
  let ei = 0
  while (ei < events.length && events[ei].date <= loan.start) apply(events[ei++])
  if (!loan.months) { for (; ei < events.length; ei++) apply(events[ei]); return { rows, points } }

  const equal = loan.installments === 'równe'
  let nLeft = loan.months, prev = loan.start, A = 0, rateOfA = NaN, C = 0
  recalc = true; shorten = false
  for (let k = 1; k <= MAX_ROWS; k++) {
    // po spłacie do zera harmonogram wznawia tylko późniejsze saldo ręczne (np. limit albo karta wykorzystane ponownie)
    if (K <= EPS && !events.slice(ei).some(e => 'set' in e && e.set > EPS)) break
    const due = addMonths(loan.start, k)
    if (nLeft < 1) nLeft = 1
    const r0 = rateAt(prev)
    if (equal && (recalc || r0 !== rateOfA)) { A = round2(annuity(K, r0 / 1200, nLeft)); rateOfA = r0 }
    if (!equal && recalc) C = K / nLeft
    recalc = false
    // odcinki okresu (prev, due]: granice na zmianach stopy i zdarzeniach
    const closeDay = () => { while (ei < events.length && events[ei].date <= due) apply(events[ei++]) }
    const days = Math.max(1, dayDiff(prev, due))
    const cuts = new Set<string>([due])
    for (const x of rates) if (x.from > prev && x.from < due) cuts.add(x.from)
    for (let j = ei; j < events.length && events[j].date <= due; j++) cuts.add(events[j].date)
    let interest = 0, cursor = prev
    for (const p of [...cuts].sort()) {
      interest += K * rateAt(cursor) / 1200 * dayDiff(cursor, p) / days
      // #207: w dniu raty kolejność to nadpłata, rata, saldo z banku – saldo z wyciągu jest stanem na koniec dnia, już po racie
      while (ei < events.length && events[ei].date <= p && !(p === due && 'set' in events[ei])) apply(events[ei++])
      cursor = p
    }
    interest = round2(interest)
    if (K <= EPS) {
      // spłacone nadpłatą w trakcie okresu: zostają tylko odsetki naliczone do dnia nadpłaty
      if (interest > 0) rows.push({ n: k, date: due, payment: interest, interest, capital: 0, balance: 0, rate: r0 })
      prev = due; nLeft -= 1
      closeDay()
      continue
    }
    if (equal && recalc) { A = round2(annuity(K, rateAt(due) / 1200, nLeft)); rateOfA = rateAt(due); recalc = false }
    if (!equal && recalc) { C = K / nLeft; recalc = false }
    let capital = nLeft === 1 ? K : equal ? Math.max(0, A - interest) : C
    if (capital > K - EPS) capital = K
    capital = round2(capital)
    K = round2(K - capital)
    rows.push({ n: k, date: due, payment: round2(capital + interest), interest, capital, balance: K, rate: r0 })
    points.push({ date: due, balance: K })
    prev = due
    closeDay()
    if (shorten && K > EPS) {
      // rata bez zmian, krótszy okres: liczba pozostałych rat wynika z salda po nadpłacie
      const r = rateAt(due) / 1200
      if (equal) nLeft = r === 0 ? Math.ceil(K / A - 1e-9) : A > K * r ? Math.ceil(Math.log(A / (A - K * r)) / Math.log(1 + r) - 1e-9) : nLeft - 1
      else nLeft = Math.ceil(K / C - 1e-9)
      shorten = false
    } else nLeft -= 1
  }
  for (; ei < events.length; ei++) apply(events[ei])
  return { rows, points }
}

export const schedule = (loan: Loan): Installment[] => run(loan).rows

/**
 * #207: kwota, która według salda z banku zostaje po planowanej ostatniej racie. Harmonogram dolicza ją w kolejnym miesiącu,
 * a bank może rozliczyć ją inaczej, więc ekran prosi o sprawdzenie. null = harmonogram kończy się w terminie.
 */
export function afterTerm(loan: Loan): { planned: string; date: string; amount: number } | null {
  if (!loan.months || !loan.balances.length) return null
  const planned = schedule({ ...loan, balances: [] }).at(-1)?.date
  const extra = planned ? schedule(loan).filter(r => r.date > planned && r.capital > 0) : []
  return extra.length ? { planned: planned!, date: extra.at(-1)!.date, amount: round2(extra.reduce((s, r) => s + r.capital, 0)) } : null
}

export interface LoanState {
  /** Saldo na dzień (0 przed uruchomieniem). */
  balance: number
  /** Ostatnie saldo ręczne nie późniejsze niż dzień – od niego liczone jest saldo bieżące. */
  manual: Balance | null
  /** Najbliższa rata po tym dniu. */
  next: Installment | null
  /** Odsetki z rat zapłaconych w roku kalendarzowym dnia (do tego dnia włącznie). */
  interestYear: number
  /** Odsetki ze wszystkich rat zapłaconych do dnia. */
  interestPaid: number
  /** Dzień ostatniej raty według harmonogramu. */
  end: string | null
  rows: Installment[]
}

export function loanState(loan: Loan, day: string): LoanState {
  const { rows, points } = run(loan)
  let balance = 0
  for (const p of points) if (p.date <= day) balance = p.balance
  let manual: Balance | null = null
  for (const b of loan.balances) if (b.date <= day && b.date >= loan.start && (!manual || b.date > manual.date)) manual = b
  const paid = rows.filter(r => r.date <= day), year = day.slice(0, 4)
  return { balance, manual, next: rows.find(r => r.date > day) ?? null,
    interestYear: round2(paid.filter(r => r.date.slice(0, 4) === year).reduce((s, r) => s + r.interest, 0)),
    interestPaid: round2(paid.reduce((s, r) => s + r.interest, 0)), end: rows.length ? rows[rows.length - 1].date : null, rows }
}

export interface LoanRow { item: Loan; state: LoanState; /** Saldo w złotych; null bez kursu waluty. */ pln: number | null; /** Najbliższa rata w złotych. */ paymentPln: number | null }
export interface LoansSummary {
  rows: LoanRow[]
  /** Suma sald w złotych (wartość dodatnia; w majątku netto odejmowana). */
  total: number
  /** Suma najbliższych rat miesięcznych, zł. */
  monthly: number
  /** Odsetki zapłacone w bieżącym roku, zł po dzisiejszym kursie. */
  interestYear: number
  unconverted: LoanRow[]
}

/** Zestawienie zobowiązań na dzień. `rate` zwraca kurs waluty do złotego albo null – wpis bez kursu zostaje poza sumami. */
export function loansSummary(items: { kind: string }[], today: string, rate: (currency: string) => number | null): LoansSummary {
  const rows = (items.filter(w => w.kind === 'loan') as Loan[]).map((item): LoanRow => {
    const state = loanState(item, today), r = item.currency === 'PLN' ? 1 : rate(item.currency)
    return { item, state, pln: r === null ? null : round2(state.balance * r), paymentPln: r === null || !state.next ? null : round2(state.next.payment * r) }
  }).sort((a, b) => (b.pln ?? 0) - (a.pln ?? 0) || a.item.name.localeCompare(b.item.name, 'pl'))
  const sum = (f: (r: LoanRow) => number | null) => round2(rows.reduce((s, r) => s + (f(r) ?? 0), 0))
  return { rows, total: sum(r => r.pln), monthly: sum(r => r.paymentPln),
    interestYear: sum(r => { const k = r.item.currency === 'PLN' ? 1 : rate(r.item.currency); return k === null ? null : r.state.interestYear * k }),
    unconverted: rows.filter(r => r.pln === null && r.state.balance > 0) }
}
