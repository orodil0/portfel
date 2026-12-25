// Parsery źródeł dziennego pliku notowań. Czyste funkcje: łatwe do testów, bez zależności.

const num = s => { const t = String(s).replace(/&nbsp;| |\s/g, '').replace(',', '.'); return t === '' || t === '-' ? null : Number(t) }
const strip = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()

/** Archiwum GPW (www.gpw.pl/archiwum-notowan, HTML): [{name, currency, close}] */
export function parseGpwArchive(html) {
  const out = []
  for (const tbody of html.match(/<tbody[\s\S]*?<\/tbody>/g) ?? []) {
    for (const tr of tbody.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
      const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1])
      if (td.length < 6) continue
      const name = strip(td[0]), close = num(strip(td[5]))
      if (name && close != null && Number.isFinite(close)) out.push({ name, currency: strip(td[1]) || null, close })
    }
  }
  return out
}

/** Poprawny punkt serii: dzień RRRR-MM-DD istniejący w kalendarzu i skończona liczba (nie NaN, nie null, nie nieskończoność). */
export const validPoint = p => !!p && typeof p.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.date) && !Number.isNaN(Date.parse(p.date + 'T00:00:00Z'))
  && new Date(p.date + 'T00:00:00Z').toISOString().slice(0, 10) === p.date && typeof p.value === 'number' && Number.isFinite(p.value)

/**
 * Kontrola zapisanej serii względem wpisu indeksu: wszystkie punkty poprawne, a ostatni zgodny z indeksem.
 * Sama zgodność ostatnich punktów nie wystarcza – NaN zapisany jako null zgadza się z null w indeksie.
 * @returns opis problemu albo null
 */
export function seriesProblem(doc, item) {
  const pts = (doc?.p ?? []).map(([date, value]) => ({ date, value }))
  if (!pts.length) return 'brak punktów'
  if (!pts.every(validPoint)) return 'niepoprawny punkt (wartość nieliczbowa albo zły dzień)'
  const last = pts.at(-1)
  if (!validPoint(item?.last) || last.date !== item.last.date || last.value !== item.last.value) return 'ostatni punkt niezgodny z indeksem'
  return null
}

/** FRED fredgraph.csv: observation_date,SP500 ; brak danych = "" lub "." */
export function parseFredCsv(csv) {
  return csv.trim().split(/\r?\n/).slice(1).map(l => l.split(',').map(x => x.trim())).filter(([d, v]) => /^\d{4}-\d\d-\d\d$/.test(d) && v && v !== '.').map(([date, v]) => ({ date, value: Number(v) })).filter(validPoint)
}

/**
 * Wersja metody ceny w pliku notowań (#66). 2 = kurs zamknięcia BEZ korekty dywidendowej (Yahoo `close`):
 * wypłaconą dywidendę aplikacja dolicza do gotówki z historii operacji, więc kurs skorygowany liczyłby ją drugi raz.
 * Serie bez tego pola (wersja 1) mogły pochodzić z kursu skorygowanego – generator odbudowuje je w całości.
 */
export const PRICE_METHOD = 2

/** Yahoo v8 chart: kurs zamknięcia bez korekty dywidendowej (uwzględnia podziały akcji) + lista podziałów. */
export function parseYahoo(j, now = Date.now()) {
  const r = j?.chart?.result?.[0]
  if (!r) throw new Error(j?.chart?.error?.description ?? 'Yahoo: brak danych')
  const c = r.indicators?.quote?.[0]?.close ?? []
  // Sesja w toku: Yahoo dokłada bieżący, jeszcze niezamknięty kurs – pomijamy go.
  const reg = r.meta?.currentTradingPeriod?.regular
  const open = reg && now / 1000 < reg.end ? reg.start : Infinity
  // Podziały: kurs sprzed podziału jest już przeliczony na nowe sztuki; aplikacja musi wiedzieć, gdzie liczba sztuk z historii przestaje pasować.
  const splits = Object.values(r.events?.splits ?? {}).filter(x => x?.date && x.numerator > 0 && x.denominator > 0)
    .map(x => ({ date: new Date(x.date * 1000).toISOString().slice(0, 10), ratio: x.numerator / x.denominator })).sort((a, b) => a.date.localeCompare(b.date))
  return { currency: r.meta?.currency ?? null, splits, points: (r.timestamp ?? []).map((t, i) => ({ t, date: new Date(t * 1000).toISOString().slice(0, 10), value: c[i] }))
    .filter(p => p.value != null && p.t < open).map(({ date, value }) => ({ date, value })).filter(validPoint) }
}

/** Czy zapisaną serię można łączyć z nowymi punktami: tylko ta sama metoda ceny (nie mieszamy kursu skorygowanego z nieskorygowanym). */
export const sameMethod = prev => !!prev && prev.method === PRICE_METHOD

/** Podziały z kilku pobrań: jedna pozycja na datę. */
export function mergeSplits(...lists) {
  const m = new Map()
  for (const list of lists) for (const x of list ?? []) if (!m.has(x.date)) m.set(x.date, x.ratio)
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([date, ratio]) => ({ date, ratio }))
}

/** Scalanie: źródła w kolejności priorytetu; dla każdej daty wygrywa pierwsze, które ma wartość. */
export function mergeSeries(...lists) {
  const m = new Map()
  for (const list of lists) for (const p of list ?? []) if (validPoint(p) && !m.has(p.date)) m.set(p.date, p.value) // błędny punkt nie wypiera poprawnego z kolejnej listy
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([date, value]) => ({ date, value }))
}

/** Tyle razy kurs musi odbiec od sąsiadów, żeby uznać go za błąd źródła (np. kurs w innej walucie podany jako złotowy, ok. 4×). */
export const SPIKE = 2
const far = (v, ref) => ref > 0 && v > 0 && (v / ref >= SPIKE ? 1 : v / ref <= 1 / SPIKE ? -1 : 0)
/**
 * Odrzuca pojedyncze wyskoki: punkt co najmniej SPIKE razy wyższy (albo niższy) od obu sąsiadów. Ostatni punkt ma tylko jednego
 * sąsiada, więc po takim skoku czeka na potwierdzenie następnym – prawdziwy ruch wejdzie wtedy z kolejnym pobraniem.
 * Punkt przy zgłoszonym podziale akcji zostaje; prawdziwy podział to zresztą trwała zmiana poziomu, nie wyskok.
 */
export function dropSpikes(points, splits = [], safe = new Set()) {
  const out = []
  points.forEach((p, i) => {
    if (safe.has(p.date)) { out.push(p); return }
    const prev = out.at(-1), next = points[i + 1]
    const a = prev && !splits.some(s => s.date > prev.date && s.date <= (next ?? p).date) && far(p.value, prev.value)
    if (!a || (next && far(p.value, next.value) !== a)) out.push(p)
  })
  return out
}

/**
 * Yahoo potrafi podać w serii w euro pojedynczy dzień w dolarach (widoczne przy ETF-ach z Xetry: kurs wyższy o 7–18%, czyli o EUR/USD).
 * To za mało na próg SPIKE, więc takie dni rozpoznajemy po tym, że nadwyżka nad sąsiadami zgadza się z kursem EUR/USD z tego dnia (NBP).
 * Ostatni punkt ma jednego sąsiada, dlatego wymaga dokładniejszej zgodności; prawdziwy ruch wróci z kolejnym pobraniem.
 * Dwóch i więcej takich dni z rzędu ta reguła nie wykrywa.
 */
export const FX_JUMP = 1.05
/** Sąsiad dalej niż tyle dni kalendarzowych (weekend i święta) to luka w historii – przez miesiące kurs mógł naprawdę tyle urosnąć. */
export const FX_MAX_GAP_DAYS = 5
const near = (a, b) => Math.abs(Date.parse(b) - Date.parse(a)) <= FX_MAX_GAP_DAYS * 864e5
const FX_TOL = 0.03, FX_TOL_LAST = 0.02, FX_NEIGHBOURS = 0.08
export async function dropCurrencyMix(points, rateOf, splits = [], safe = new Set()) {
  const out = []
  for (const [i, p] of points.entries()) {
    const prev = out.at(-1), next = points[i + 1]
    const calm = prev && near(prev.date, p.date) && (!next || near(p.date, next.date)) && !safe.has(p.date) && !splits.some(s => s.date > prev.date && s.date <= (next ?? p).date)
      && p.value / prev.value >= FX_JUMP && (!next || (p.value / next.value >= FX_JUMP && Math.abs(next.value / prev.value - 1) <= FX_NEIGHBOURS))
    if (calm) {
      const rate = await rateOf(p.date)
      if (rate > 0 && Math.abs(p.value / (next ? Math.sqrt(prev.value * next.value) : prev.value) / rate - 1) <= (next ? FX_TOL : FX_TOL_LAST)) continue
    }
    out.push(p)
  }
  return out
}

/** Nazwa ostatniej tabeli A NBP nie późniejszej niż `date`, ze spisu dir.txt / dirRRRR.txt. */
export function nbpTableName(dir, date) {
  const want = date.slice(2, 4) + date.slice(5, 7) + date.slice(8, 10)
  return dir.split(/\r?\n/).map(l => l.match(/a\d{3}z(\d{6})/)).filter(m => m && m[1] <= want).sort((a, b) => a[1].localeCompare(b[1])).at(-1)?.[0] ?? null
}
/** EUR/USD z tabeli A NBP (XML): kurs średni EUR przez kurs średni USD; null, gdy któregoś brak. */
export function nbpEurUsd(xml) {
  const rate = code => Number(xml.match(new RegExp(`<kod_waluty>${code}</kod_waluty>\\s*<kurs_sredni>([0-9,]+)`))?.[1]?.replace(',', '.') ?? NaN)
  const r = rate('EUR') / rate('USD')
  return Number.isFinite(r) ? r : null
}

/**
 * Źródło potrafi przy ponownym pobraniu podać za wiele dni jeden i ten sam, dawno nieaktualny kurs. Gdy nowa wartość to taka
 * powtarzana stała (co najmniej FROZEN razy wśród ostatnich zapisanych sesji), a na ten dzień mamy zapisany inny kurs – zostaje zapisany.
 */
export const FROZEN = 5
export function keepStored(fresh, stored = []) {
  const old = new Map(stored.map(p => [p.date, p.value])), seen = new Map()
  for (const p of stored.slice(-60)) seen.set(p.value, (seen.get(p.value) ?? 0) + 1)
  return fresh.map(p => old.has(p.date) && old.get(p.date) !== p.value && seen.get(p.value) >= FROZEN ? { date: p.date, value: old.get(p.date) } : p)
}

/** Od ilu sesji z rzędu kurs stoi w miejscu (liczone od końca serii). */
export function flatRun(points) {
  let n = 0
  while (n < points.length && points[points.length - 1 - n].value === points.at(-1).value) n++
  return n
}

/** Dni robocze (pn–pt) od `from` do `to` włącznie. */
export function weekdays(from, to) {
  const out = [], d = new Date(from + 'T12:00:00Z'), end = new Date(to + 'T12:00:00Z')
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10))
  return out
}
export const slug = s => s.replace(/[^A-Za-z0-9.^_-]/g, '_')

/** Dociąganie historii wstecz porcjami: zakres przed najstarszym zapisanym dniem, nie dalej niż `target`.
 *  Zwraca null, gdy historia już sięga celu. */
export function backfillRange(earliest, target, chunkDays) {
  if (!earliest || earliest <= target) return null
  const d = new Date(earliest + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() - 1)
  const to = d.toISOString().slice(0, 10)
  d.setUTCDate(d.getUTCDate() - chunkDays + 1)
  const from = d.toISOString().slice(0, 10)
  return { from: from < target ? target : from, to }
}

/** Lista z symbols.json › lists → wpisy jak w `extra` (jedno źródło: Yahoo). id = klucz + suffix; symbol Yahoo = id albo wyjątek z `yahoo`. */
export function expandList(list) {
  return Object.entries(list.symbols ?? {}).map(([key, label]) => ({ id: key + (list.suffix ?? ''), label, kind: list.kind === 'akcja' ? 'akcja' : 'inne', currency: list.currency,
    strictCurrency: true, sources: [{ yahoo: list.yahoo?.[key] ?? key + (list.suffix ?? '') }] }))
}

/** Typy archiwum GPW dla ETF i ETC (układ tabeli jak dla akcji). Bierzemy z nich tylko walory wpisane w symbols.json. */
export const GPW_ETF_TYPES = [241, 560]

/**
 * Które punkty z archiwum GPW wolno dołączyć do zapisanej serii. Archiwum podaje kurs bez korekty o podziały, a Yahoo po korekcie,
 * więc odpadają dni sprzed ostatniego znanego podziału oraz niezgłoszonego: co najmniej SPLIT_RUN kolejnych porównywalnych sesji,
 * w których kursy różnią się dokładnie całkowitą krotność (≥2). Kurs w obcej walucie zmienia się z dnia na dzień, więc tego warunku
 * nie spełnia – wtedy rozstrzyga GPW.
 */
export const SPLIT_RUN = 5
export function gpwUsable(points, stored = [], splits = []) {
  const old = new Map(stored.map(p => [p.date, p.value]))
  const lastSplit = splits.map(s => s.date).sort().at(-1) ?? ''
  const factor = r => { const n = Math.round(r); return n >= 2 && Math.abs(r - n) / n < 0.002 ? n : 0 }
  let cut = '', run = 0, prev = 0
  for (const p of points) {
    const v = old.get(p.date)
    if (!(v > 0 && p.value > 0)) continue
    const f = factor(p.value / v) || -factor(v / p.value)
    run = f && f === prev ? run + 1 : f ? 1 : 0
    prev = f
    if (run >= SPLIT_RUN) cut = p.date
  }
  return points.filter(p => p.date > cut && p.date >= lastSplit)
}
