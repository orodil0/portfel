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
