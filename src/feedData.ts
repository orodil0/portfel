/** Dzienny plik notowań w aplikacji: pobieranie, pamięć podręczna w IndexedDB i ceny bieżące pozycji. */
import { db, getMeta, setMeta } from './db'
import { feedIdFor, feedIndex, feedSeries, type FeedIndex } from './core/sources/feed'
import { eurostatHicp } from './core/sources/eurostat'
import type { Series } from './core/sources/types'

const f = (url: string) => fetch(url)
/** Indeks sprawdzamy zawsze na serwerze (bez kopii przeglądarki) – po dociągnięciu historii widać zmiany od razu. */
const fresh = (url: string) => fetch(url, { cache: 'no-cache' })
let indexP: Promise<FeedIndex | null> | null = null
const mem = new Map<string, Promise<Series | null>>()

export function loadIndex() {
  // błąd sieci nie jest zapamiętywany na całą sesję – następne wywołanie spróbuje ponownie (#32)
  return (indexP ??= feedIndex(fresh).then(async i => { await setMeta('feedIndex', i); return i })
    .catch(async () => { indexP = null; return getMeta<FeedIndex | null>('feedIndex', null) }))
}

/** Szereg z pliku notowań; offline – ostatnia zapisana kopia. */
export function loadSeries(id: string): Promise<Series | null> {
  let p = mem.get(id)
  if (!p) {
    p = (async () => {
      const key = 'feed:' + id
      const cached = await getMeta<Series | null>(key, null)
      const idx = await loadIndex()
      // kopia aktualna tylko dla tej samej wersji pliku notowań (kilka aktualizacji dziennie, np. dociąganie historii)
      if (cached && idx && (cached as Series & { feedUpdated?: string }).feedUpdated === idx.updated) return cached
      const v = idx ? `?v=${encodeURIComponent(idx.updated)}` : ''
      try { const s = await feedSeries(id, u => f(u + v)); await setMeta(key, { ...s, feedUpdated: idx?.updated }); return s } catch { mem.delete(id); return cached }
    })()
    mem.set(id, p)
  }
  return p
}

/** Identyfikator w pliku notowań dla symbolu z importu (null, gdy go nie ma). */
export async function feedIdOf(symbol: string): Promise<string | null> {
  const idx = await loadIndex()
  if (!idx) return null
  const ids = new Set(idx.items.map(i => i.id))
  const hit = feedIdFor(symbol).find(c => ids.has(c))
  if (hit) return hit
  // nazwa skrócona z GPW (np. PKOBP → PKO.WA, CDPROJEKT → CDR.WA) – mBank i PKO podają nazwy, nie tickery
  const name = symbol.toUpperCase().replace(/\.(PL|WA)$/, '')
  return idx.items.find(i => i.label?.toUpperCase() === name && i.id.endsWith('.WA'))?.id ?? null
}

export async function seriesFor(symbol: string) {
  const id = await feedIdOf(symbol)
  return id ? loadSeries(id) : null
}

/** Inflacja HICP PL z Eurostatu, z kopią offline. */
/** Pobieramy od 2010 r. (ok. 200 liczb), żeby porównanie działało dla każdego okresu, także sprzed notowań. */
const HICP_FROM = '2010-01'
export async function loadInflation(from: string = HICP_FROM): Promise<Series | null> {
  if (from > HICP_FROM) from = HICP_FROM
  const key = 'hicp:PL'
  const cached = await getMeta<Series | null>(key, null)
  if (cached && cached.fetchedAt === new Date().toISOString().slice(0, 10) && cached.points[0]?.date <= from.slice(0, 7)) return cached
  try { const s = await eurostatHicp.series('PL', from, f); await setMeta(key, s); return s } catch { return cached }
}

/** Symbole już uzgodnione w tej sesji – nowe symbole (np. po pierwszym imporcie) pobieramy od razu (#32). */
const synced = new Set<string>()
/** Raz na sesję: ustaw ceny pozycji z pliku notowań, jeśli są nowsze niż zapisane (także ręczne). */
export async function syncPrices(symbols: string[]) {
  let n = 0
  for (const s of symbols) {
    if (synced.has(s)) continue
    const series = await seriesFor(s)
    const last = series?.points.at(-1)
    if (!series || !last) continue // brak w indeksie albo chwilowy błąd – spróbujemy przy następnej zmianie danych
    synced.add(s)
    const cur = await db.prices.get(s)
    if (cur && cur.asOf.slice(0, 10) >= last.date) continue
    await db.prices.put({ symbol: s, price: last.value, currency: series.currency ?? cur?.currency ?? 'PLN', asOf: last.date, source: 'notowania' })
    n++
  }
  return n
}
