/**
 * Wycena portfela w czasie i stopa zwrotu ważona czasem (TWR) – do porównań z benchmarkiem (etap 3).
 * Pozycje bez notowań wyceniane są po koszcie zakupu (płasko) – liczba takich pozycji trafia do wyniku.
 */
import type { Tx } from './types'
import { addLot, lotIdOf, lotKey, LOT_EPS, takeLots, txOrder, type LotBook, splitLots } from './lots'
import type { FX } from './fx'
import type { Point } from './sources/types'

/** `account` – rachunek partii: symbol o sprzecznej tożsamości ma cenę per rachunek (#68). */
export type PriceAt = (symbol: string, date: string, account?: string) => { value: number; currency: string } | null
export interface ValuePoint { date: string; value: number; flow: number
  /** Pojedyncze przepływy z datą operacji (zł) – do przeliczenia na inną walutę po kursie z dnia operacji (#65). */
  flows?: { date: string; amount: number }[]
  /** Część wartości (zł) wyceniona po koszcie partii albo szacunkiem liniowym – brak notowania w tym dniu (#63). */
  atCost?: number
  /** 13b: wartość papierów w zł według waloru (suma rachunków widoku) – tylko w pierwszym i ostatnim punkcie serii. */
  bySymbol?: Record<string, number> }

const day = (s: string) => s.slice(0, 10)
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** Daty co `step` dni od `from` do `to` włącznie (ostatnia zawsze = `to`). */
export function sampleDates(from: string, to: string, step = 7): string[] {
  const out: string[] = []
  for (let d = day(from); d < day(to); d = addDays(d, step)) out.push(d)
  out.push(day(to))
  return out
}

/** Dni, w których kapitał wchodzi do portfela albo z niego wychodzi (te same operacje, które `valueSeries` liczy jako przepływ). */
export function flowDays(tx: Tx[], keep: (account: string) => boolean): string[] {
  return [...new Set(tx.filter(t => keep(t.account) && (t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL' || t.type === 'TRANSFER' || (t.type === 'BUY' && t.source === 'opening'))).map(t => day(t.date)))].sort()
}

/**
 * Daty do liczenia stopy zwrotu (#93): próbki wykresu plus każdy dzień przepływu i dzień przed nim.
 * TWR traktuje przepływ jak wniesiony na początku odcinka, więc odcinek z przepływem musi zaczynać się wyceną z poprzedniego dnia –
 * inaczej wzrost sprzed wpłaty dzieli się przez kapitał powiększony o wpłatę i wynik zależy od gęstości próbek.
 */
export function withFlowDays(sample: string[], flows: string[]): string[] {
  if (sample.length < 2) return sample
  const from = sample[0], to = sample[sample.length - 1], out = new Set(sample)
  for (const f of flows) if (f > from && f <= to) { out.add(f); const prev = addDays(f, -1); if (prev > from) out.add(prev) }
  return [...out].sort()
}

/** Ostatnia wartość nie późniejsza niż `date`, najwyżej `maxAge` dni wstecz. Punkty posortowane rosnąco. */
export function pointAt(points: Point[], date: string, maxAge = 10): number | null {
  let lo = 0, hi = points.length - 1, best = -1
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (points[mid].date <= date) { best = mid; lo = mid + 1 } else hi = mid - 1 }
  if (best < 0) return null
  return (Date.parse(date) - Date.parse(points[best].date)) / 864e5 <= maxAge ? points[best].value : null
}

/**
 * #66: kontrola podziałów akcji. Kurs z pliku notowań sprzed podziału jest przeliczony na nowe sztuki, a liczba sztuk
 * w historii operacji sprzed podziału – nie. Dla waloru trzymanego przed podziałem notowania sprzed (ostatniego takiego) podziału
 * nie nadają się do mnożenia przez liczbę sztuk: zwracamy datę, od której seria jest uzgodniona (null = bez przerwy).
 */
export function splitBreak(splits: { date: string; ratio: number }[] | undefined, firstTrade: string | undefined): string | null {
  if (!splits?.length || !firstTrade) return null
  const after = splits.filter(s => s.date > firstTrade.slice(0, 10) && s.ratio !== 1).map(s => s.date).sort()
  return after.at(-1) ?? null
}

/**
 * Zmiana ceny waloru w okresie – ale nie wcześniej niż od pierwszego zakupu trzymanej pozycji.
 * Walor kupiony w trakcie okresu nie dostaje wyniku za czas, gdy go nie było w portfelu.
 * @param rate kurs waluty notowania na dzień (1 dla PLN). Zwraca % i faktyczny początek pomiaru.
 */
export function heldReturn(points: Point[], from: string, firstLot: string | undefined, rate: (d: string) => number = () => 1): { ret: number; since: string; line: Point[] } | null {
  const bought = firstLot?.slice(0, 10)
  const since = bought && bought > from ? bought : from
  const p0 = pointAt(points, since, 10), p1 = points.at(-1)
  if (!p0 || !p1 || p1.date < since) return null
  return { ret: ((p1.value * rate(p1.date)) / (p0 * rate(since)) - 1) * 100, since, line: points.filter(p => p.date >= since) }
}

/**
 * Wynik TRZYMANEJ pozycji w okresie, ważony kapitałem – jedna liczba dla waloru kupowanego w kilku terminach.
 * Partia sprzed okresu startuje od wartości po kursie z początku okresu, partia kupiona w okresie – od swojego kosztu;
 * wynik = wartość dziś / suma tych wartości początkowych − 1. Dla okresu obejmującego wszystkie zakupy to dokładnie „wynik od zakupu”.
 * @param lots otwarte partie (koszt w zł z prowizją) @param rate kurs waluty notowania na dzień @param endValue wartość pozycji dziś w zł (domyślnie z ostatniego notowania)
 * @returns ret w %, since = początek pomiaru (pierwszy zakup, gdy pozycja powstała w okresie), added = czy w okresie dokupiono
 */
export function positionReturn(lots: { date: string; qty: number; unitPln: number }[], points: Point[], from: string, rate: (d: string) => number = () => 1, endValue?: number): { ret: number; since: string; added: boolean; line: Point[] } | null {
  const open = lots.filter(l => l.qty > 1e-9)
  const p1 = points.at(-1)
  if (!open.length || !p1) return null
  const first = open.map(l => l.date.slice(0, 10)).sort()[0]
  const since = first > from ? first : from
  if (p1.date < since) return null
  const old = open.filter(l => l.date.slice(0, 10) < from)
  const p0 = old.length ? pointAt(points, from, 10) : null
  if (old.length && !p0) return null
  let start = 0, qty = 0
  for (const l of open) { qty += l.qty; start += l.date.slice(0, 10) < from ? l.qty * p0! * rate(from) : l.qty * l.unitPln }
  if (!(start > 0)) return null
  const end = endValue ?? qty * p1.value * rate(p1.date)
  return { ret: (end / start - 1) * 100, since, added: first <= from && open.some(l => l.date.slice(0, 10) > from), line: points.filter(p => p.date >= since) }
}

/**
 * Wartość wybranych rachunków (papiery + gotówka, w PLN) w podanych dniach oraz przepływy zewnętrzne od poprzedniej daty.
 * Przepływ = wpłata/wypłata, bilans otwarcia (papiery wniesione) i każdy przelew własny – ta sama reguła co w wyniku (#64):
 * dwie strony w zbiorze znoszą się, samotna strona nie tworzy zysku. Parametr `_whole` zostaje dla zgodności wywołań.
 */
export function valueSeries(tx: Tx[], keep: (a: string) => boolean, priceAt: PriceAt, fx: FX, dates: string[], _whole: boolean,
  /** Ostatnia znana cena waloru bez notowań historycznych: wartość między zakupem a tą ceną rozkładamy liniowo (szacunek zamiast skoku w ostatnim dniu). */
  lastKnown?: (symbol: string, account?: string) => { value: number; currency: string; date: string } | null,
  /** Walor, którego przebieg między zakupem a dziś jest modelem, a nie brakiem danych (obligacje oszczędnościowe): nie liczy się do udziału szacunków. */
  modelled?: (symbol: string, account?: string) => boolean) {
  const rates = new Map<string, number>()
  const rate = (c: string, d: string) => { const k = c + d; let r = rates.get(k); if (r === undefined) { r = fx.rate(c, d, false); rates.set(k, r) } return r }
  // #63 B: te same partie FIFO (rachunek + symbol) i ta sama kolejność operacji co w silniku podatkowym
  const sorted = tx.filter(t => keep(t.account)).sort(txOrder)
  const book: LotBook = new Map(), cash = new Map<string, number>()
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  const atCost = new Set<string>()
  const out: ValuePoint[] = []
  let i = 0
  for (const d of dates) {
    let flow = 0
    const flows: { date: string; amount: number }[] = []
    const ext = (date: string, amount: number) => { flow += amount; flows.push({ date, amount }) }
    for (; i < sorted.length && day(sorted[i].date) <= d; i++) {
      const t = sorted[i], s = t.symbol ?? '?', r = rate(t.currency, day(t.date))
      if (t.type === 'BUY') {
        const v = (t.quantity * t.price + t.fee) * r
        if (t.quantity > LOT_EPS) addLot(book, lotKey(t.account, s), { date: day(t.date), qty: t.quantity, unitPln: v / t.quantity, unitCcy: (t.quantity * t.price + t.fee) / t.quantity, currency: t.currency, id: lotIdOf(t) })
        if (t.source === 'opening') ext(day(t.date), v); else add(cash, t.currency, -(t.quantity * t.price + t.fee))
      } else if (t.type === 'SELL') {
        takeLots(book, lotKey(t.account, s), t.quantity, lotIdOf(t)); add(cash, t.currency, t.quantity * t.price - t.fee)
      } else if (t.type === 'SPLIT') {
        splitLots(book, lotKey(t.account, s), t.quantity)
      } else {
        add(cash, t.currency, t.amount)
        if (t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL' || t.type === 'TRANSFER') ext(day(t.date), t.amount * r)
      }
    }
    let value = 0, est = 0
    const edge = d === dates[0] || d === dates[dates.length - 1]
    const bySymbol: Record<string, number> = {}
    const put = (s: string, v: number) => { value += v; if (edge) bySymbol[s] = (bySymbol[s] ?? 0) + v }
    for (const [key, lots] of book) {
      if (!lots.length) continue
      const cut = key.indexOf('§'), s = key.slice(cut + 1), account = key.slice(0, cut), p = priceAt(s, d, account)
      if (p) { put(s, lots.reduce((q, l) => q + l.qty, 0) * p.value * rate(p.currency, d)); continue }
      // bez notowania: każda pozostała partia po swoim koszcie; gdy znamy cenę dzisiejszą – liniowo od kosztu partii (w dniu jej zakupu) do tej ceny
      const model = modelled?.(s, account) ?? false
      if (!model) atCost.add(s)
      const k = lastKnown?.(s, account)
      for (const l of lots) {
        const c = l.qty * l.unitPln
        let v = c
        if (k && k.date > l.date && d > l.date) {
          const now = l.qty * k.value * rate(k.currency, k.date)
          v = c + (now - c) * Math.min(1, (Date.parse(d) - Date.parse(l.date)) / (Date.parse(k.date) - Date.parse(l.date)))
        }
        put(s, v); if (!model) est += v
      }
    }
    for (const [c, v] of cash) if (Math.abs(v) > 0.005) value += v * rate(c, d)
    out.push({ date: d, value, flow, flows, ...(est ? { atCost: est } : {}), ...(edge ? { bySymbol } : {}) })
  }
  return { points: out, atCost: [...atCost] }
}

/** 13b: wpływ jednego waloru na wynik okresu, w zł. */
export interface Impact {
  symbol: string
  /** Wartość pozycji na początku i na końcu okresu (0, gdy pozycji wtedy nie było). */
  start: number; end: number
  /** Zakupy w okresie (z prowizją; także papiery wniesione bilansem otwarcia), sprzedaże (po prowizji), dywidendy netto (po podatku u źródła). */
  bought: number; sold: number; income: number
  /** end − start − bought + sold + income. */
  impact: number
  /** Pozycja powstała w okresie / została w nim sprzedana w całości. */
  opened: boolean; closed: boolean
}

/**
 * 13b: wpływ walorów na wynik okresu, liczony z operacji okresu – nie z mnożenia dziś posiadanej kwoty przez historyczną stopę.
 * Dla każdego waloru: wartość na końcu − wartość na początku − zakupy + sprzedaże + dywidendy netto, na tych samych partiach,
 * notowaniach i kursach co `valueSeries` (pierwszy i ostatni punkt serii niosą wartości według waloru).
 * Suma wpływów + `other` (opłaty, odsetki i inne operacje gotówkowe bez waloru) + `fxCash` (zmiana kursu gotówki w walutach) = `total`,
 * czyli wynik okresu tej serii (`periodGain`). `fxCash` jest resztą tej tożsamości; dla danych w samych złotych wynosi 0.
 * @param tx te same operacje i ten sam filtr rachunków co w `valueSeries` @param points wynik `valueSeries` (co najmniej dwa punkty)
 */
export function positionImpacts(tx: Tx[], keep: (a: string) => boolean, fx: FX, points: ValuePoint[]): { rows: Impact[]; other: number; fxCash: number; total: number } {
  if (points.length < 2) return { rows: [], other: 0, fxCash: 0, total: 0 }
  const first = points[0], last = points[points.length - 1]
  const rows = new Map<string, Impact>()
  const row = (symbol: string) => { let r = rows.get(symbol); if (!r) { r = { symbol, start: 0, end: 0, bought: 0, sold: 0, income: 0, impact: 0, opened: false, closed: false }; rows.set(symbol, r) } return r }
  for (const [s, v] of Object.entries(first.bySymbol ?? {})) row(s).start = v
  for (const [s, v] of Object.entries(last.bySymbol ?? {})) row(s).end = v
  let other = 0
  for (const t of tx) {
    const d = day(t.date)
    if (!keep(t.account) || d <= first.date || d > last.date) continue
    const r = fx.rate(t.currency, d, false)
    if (t.type === 'BUY') row(t.symbol ?? '?').bought += (t.quantity * t.price + t.fee) * r
    else if (t.type === 'SELL') row(t.symbol ?? '?').sold += (t.quantity * t.price - t.fee) * r
    else if (t.type === 'SPLIT' || t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL' || t.type === 'TRANSFER') continue
    else if ((t.type === 'DIVIDEND' || t.type === 'WHT') && t.symbol) row(t.symbol).income += t.amount * r
    else other += t.amount * r
  }
  let sum = 0
  for (const r of rows.values()) {
    r.impact = r.end - r.start - r.bought + r.sold + r.income
    r.opened = r.start < 0.005 && r.bought > 0
    r.closed = r.end < 0.005 && (r.start >= 0.005 || r.bought > 0)
    sum += r.impact
  }
  const total = periodGain(points)
  return { rows: [...rows.values()].sort((a, b) => b.impact - a.impact), other, fxCash: total - sum - other, total }
}

/**
 * Wartość i „wpłacone netto” w walucie widoku (#65). Wartość przeliczamy po kursie z dnia próbki, a kapitał tak:
 * wartość z początku okresu zamrożona po kursie z pierwszego dnia, każdy przepływ po kursie z dnia operacji.
 * Dzięki temu sama zmiana kursu jest wynikiem, a nie „wypłatą”. `rate(d)` = ile zł za jednostkę waluty w dniu d.
 */
export function inCurrency(points: ValuePoint[], rate: (date: string) => number): { value: Point[]; paid: Point[] } {
  const value: Point[] = [], paid: Point[] = []
  let p = 0
  points.forEach((pt, i) => {
    if (!i) p = pt.value / rate(pt.date)
    else for (const f of pt.flows ?? [{ date: pt.date, amount: pt.flow }]) p += f.amount / rate(f.date)
    value.push({ date: pt.date, value: pt.value / rate(pt.date) }); paid.push({ date: pt.date, value: p })
  })
  return { value, paid }
}

/**
 * Rachunki znane tylko z raportów brokera (bez historii operacji): wartość w podanych dniach = ostatnia wycena z raportu
 * nie późniejsza niż ten dzień (schodkowo – bez wymyślania przebiegu między raportami, #93); przed pierwszą wyceną 0.
 * Historia wpłat jest nieznana, więc zmiany wyceny nie da się rozdzielić na wpłatę i wynik: każda zmiana (także pierwsze
 * pojawienie się rachunku) jest tu przepływem neutralnym dla wyniku. Zmiana wyceny nie jest ani zyskiem, ani wpłatą –
 * pokazujemy ją osobno (`valueLines`).
 */
export function reportedSeries(accounts: { points: Point[] }[], dates: string[]): ValuePoint[] {
  const out: ValuePoint[] = dates.map(date => ({ date, value: 0, flow: 0, flows: [] }))
  for (const a of accounts) {
    const pts = [...a.points].sort((x, y) => x.date.localeCompare(y.date))
    let j = -1
    dates.forEach((d, i) => { while (j + 1 < pts.length && pts[j + 1].date <= d) j++; if (j >= 0) out[i].value += pts[j].value })
  }
  for (let i = 1; i < out.length; i++) { const dv = out[i].value - out[i - 1].value; if (Math.abs(dv) > 1e-9) { out[i].flow = dv; out[i].flows = [{ date: out[i].date, amount: dv }] } }
  return out
}

/**
 * #93: rachunek z raportów, na którym użytkownik potwierdził wszystkie wpłaty i wypłaty z datami – ma pełny wynik.
 * Wartość = ostatnia wycena plus przepływy po niej (do następnej wyceny wpłata leży „po koszcie”); przed pierwszą wyceną
 * sam wniesiony kapitał. Przepływ trafia do próbki, w której okresie (poprzednia, bieżąca] leży data operacji.
 */
export function confirmedSeries(accounts: { points: Point[]; flows: { date: string; amount: number }[] }[], dates: string[]): ValuePoint[] {
  const out: ValuePoint[] = dates.map(date => ({ date, value: 0, flow: 0, flows: [] }))
  for (const a of accounts) {
    const pts = [...a.points].sort((x, y) => x.date.localeCompare(y.date))
    let j = -1
    dates.forEach((d, i) => {
      while (j + 1 < pts.length && pts[j + 1].date <= d) j++
      const since = j >= 0 ? pts[j].date : ''
      out[i].value += (j >= 0 ? pts[j].value : 0) + a.flows.filter(f => f.date > since && f.date <= d).reduce((s, f) => s + f.amount, 0)
      // pierwszy punkt niesie wszystkie wcześniejsze przepływy (jak valueSeries) – z nich powstaje „wpłacone netto” od początku historii
      for (const f of a.flows) if ((i === 0 || f.date > dates[i - 1]) && f.date <= d) { out[i].flow += f.amount; out[i].flows!.push(f) }
    })
  }
  return out
}

/**
 * Linie karty „Wartość portfela w czasie” w walucie widoku (#93). `tracked` = rachunki z historią operacji,
 * `reported` = rachunki znane tylko z raportów (te same daty). Linia odniesienia = kapitał rachunków z historią
 * plus bieżąca wycena rachunków z raportów, więc różnica między liniami to wyłącznie wynik rachunków z historią (od początku historii;
 * `result` i `flows` dotyczą samego okresu).
 * `loose` = zmiana wyceny rachunków z raportów w okresie – nierozdzielona na wpłaty i wynik.
 */
export function valueLines(tracked: ValuePoint[], reported: ValuePoint[] | null, rate: (date: string) => number): { value: Point[]; paid: Point[]; loose: number; flows: number; result: number } {
  const t = inCurrency(tracked, rate)
  const rep = tracked.map((p, i) => (reported?.[i]?.value ?? 0) / rate(p.date))
  const value = t.value.map((p, i) => ({ date: p.date, value: p.value + rep[i] }))
  // „Wpłacone netto” liczone od początku historii, nie od początku okresu: pierwszy punkt niesie wszystkie wcześniejsze wpłaty i wypłaty
  // (po kursie z dnia operacji). Linia kończy się więc na tej samej kwocie dla każdego okresu, a odstęp od wartości to zysk od początku.
  const first = tracked[0]
  const before = first ? (first.flows ?? [{ date: first.date, amount: first.flow }]).reduce((s, f) => s + f.amount / rate(f.date), 0) : 0
  const shift = first ? before - t.value[0].value : 0
  const paid = t.paid.map((p, i) => ({ date: p.date, value: p.value + shift + rep[i] }))
  const n = tracked.length - 1
  if (n < 0) return { value, paid, loose: 0, flows: 0, result: 0 }
  return { value, paid, loose: rep[n] - rep[0], flows: t.paid[n].value - t.value[0].value, result: t.value[n].value - t.paid[n].value }
}
/** Suma dwóch szeregów na tych samych datach (operacje + rachunki z raportów). */
export const addSeries = (a: ValuePoint[], b: ValuePoint[]): ValuePoint[] =>
  a.map((p, i) => ({ date: p.date, value: p.value + (b[i]?.value ?? 0), flow: p.flow + (b[i]?.flow ?? 0), flows: [...(p.flows ?? []), ...(b[i]?.flows ?? [])] }))

/**
 * TWR: skumulowany wynik w % dla każdej daty. Wpłata netto pracuje od początku odcinka (podstawa = wartość poprzednia + wpłata),
 * wypłata netto wychodzi na jego końcu (wynik odcinka = wartość końcowa + wypłata do wartości poprzedniej).
 * Wypłata liczona od początku dnia zostawiała w podstawie tylko resztkę: sprzedaż z zyskiem i wypłata prawie całości
 * dawały wynik odcinka rzędu setek procent (albo −100% przy stracie), a wypłata większa niż wczorajsza wycena gubiła odcinek.
 */
export function twr(points: ValuePoint[]): Point[] {
  const out: Point[] = []
  let acc = 1
  points.forEach((p, i) => {
    if (i > 0) {
      const prev = points[i - 1].value, base = p.flow >= 0 ? prev + p.flow : prev, end = p.flow >= 0 ? p.value : p.value - p.flow
      if (base > 1e-6 && end >= 0) acc *= end / base
    }
    out.push({ date: p.date, value: (acc - 1) * 100 })
  })
  return out
}

export interface RealResult {
  /** Wartość portfela ponad wpłaty urealnione, w % tych wpłat, dzień po dniu (0 = dokładnie inflacja). */
  line: Point[]
  /** Wpłaty urealnione na koniec: wartość początkowa okresu i każda wpłata lub wypłata powiększone o inflację od własnej daty. */
  indexed: number
  value: number
  /** Wartość minus wpłaty urealnione (zł): tyle portfel zarobił ponad inflację albo stracił wobec niej. */
  excess: number
  /** `excess` w % wpłat urealnionych; null, gdy wpłaty urealnione nie są dodatnie (wypłacono więcej, niż wniesiono). */
  pct: number | null
}
/**
 * Porównanie z benchmarkiem ważone pieniądzem: każda złotówka rośnie z benchmarkiem (inflacją albo indeksem) od dnia,
 * w którym weszła do portfela, więc lata, gdy kapitał był mały, nie obciążają pieniędzy wpłaconych później.
 * (Stopa ważona czasem liczy każdy dzień tak samo, bez względu na kwotę.) Dla indeksu: „gdyby te same wpłaty trafiały w indeks”.
 * @param level poziom benchmarku w danym dniu w zł (dowolna stała podstawa); liczy się tylko stosunek poziomów. Brak poziomu = brak wyniku.
 */
export function realResult(points: ValuePoint[], level: (date: string) => number): RealResult | null {
  if (points.length < 2) return null
  const l0 = level(points[0].date)
  if (!(l0 > 0)) return null
  let units = points[0].value / l0 // kapitał w „cenach stałych”: kwota podzielona przez poziom cen z dnia wniesienia
  const line: Point[] = []
  let indexed = points[0].value, missing = false // brak poziomu w dniu przepływu albo na końcu: wynik byłby po cichu zaniżony albo zawyżony
  points.forEach((p, i) => {
    if (i > 0) for (const f of p.flows ?? (p.flow ? [{ date: p.date, amount: p.flow }] : [])) { const l = level(f.date); if (l > 0) units += f.amount / l; else missing = true }
    const l = level(p.date)
    if (!(l > 0)) { if (i === points.length - 1) missing = true; return }
    indexed = units * l
    if (indexed > 1e-6) line.push({ date: p.date, value: (p.value / indexed - 1) * 100 })
  })
  if (missing) return null
  const value = points[points.length - 1].value, excess = value - indexed
  return { line, indexed, value, excess, pct: indexed > 1e-6 ? (excess / indexed) * 100 : null }
}

/** Zysk w zł w okresie: wartość końcowa − początkowa − przepływy w trakcie. */
export function periodGain(points: ValuePoint[]): number {
  if (points.length < 2) return 0
  return points[points.length - 1].value - points[0].value - points.slice(1).reduce((s, p) => s + p.flow, 0)
}
