/** Dzienny plik notowań w aplikacji: pobieranie, pamięć podręczna w IndexedDB i ceny bieżące pozycji. */
import { db, getMeta, setMeta } from './db'
import { feedIdFor, feedIndex, feedSeries, type FeedIndex } from './core/sources/feed'
import { eurostatHicp } from './core/sources/eurostat'
import type { Series } from './core/sources/types'

const f = (url: string) => fetch(url)
let indexP: Promise<FeedIndex | null> | null = null
const mem = new Map<string, Promise<Series | null>>()

export function loadIndex() {
  return (indexP ??= feedIndex(f).then(async i => { await setMeta('feedIndex', i); return i })
    .catch(async () => getMeta<FeedIndex | null>('feedIndex', null)))
}

/** Szereg z pliku notowań; offline – ostatnia zapisana kopia. */
export function loadSeries(id: string): Promise<Series | null> {
  let p = mem.get(id)
  if (!p) {
    p = (async () => {
      const key = 'feed:' + id
      const cached = await getMeta<Series | null>(key, null)
      const idx = await loadIndex()
      if (cached && idx && cached.fetchedAt >= idx.updated.slice(0, 10)) return cached
      try { const s = await feedSeries(id, f); await setMeta(key, s); return s } catch { return cached }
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
  return feedIdFor(symbol).find(c => ids.has(c)) ?? null
}

export async function seriesFor(symbol: string) {
  const id = await feedIdOf(symbol)
  return id ? loadSeries(id) : null
}

/** Inflacja HICP PL z Eurostatu, z kopią offline. */
export async function loadInflation(from: string): Promise<Series | null> {
  const key = 'hicp:PL'
  const cached = await getMeta<Series | null>(key, null)
  if (cached && cached.fetchedAt === new Date().toISOString().slice(0, 10) && cached.points[0]?.date <= from.slice(0, 7)) return cached
  try { const s = await eurostatHicp.series('PL', from, f); await setMeta(key, s); return s } catch { return cached }
}

let synced = false
/** Raz na sesję: ustaw ceny pozycji z pliku notowań, jeśli są nowsze niż zapisane (także ręczne). */
export async function syncPrices(symbols: string[]) {
  if (synced) return 0
  synced = true
  let n = 0
  for (const s of symbols) {
    const series = await seriesFor(s)
    const last = series?.points.at(-1)
    if (!series || !last) continue
    const cur = await db.prices.get(s)
    if (cur && cur.asOf.slice(0, 10) >= last.date) continue
    await db.prices.put({ symbol: s, price: last.value, currency: series.currency ?? cur?.currency ?? 'PLN', asOf: last.date, source: 'notowania' })
    n++
  }
  return n
}
