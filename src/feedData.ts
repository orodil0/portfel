/** Dzienny plik notowań w aplikacji: pobieranie, pamięć podręczna w IndexedDB i ceny bieżące pozycji. */
import { db, getMeta, setMeta } from './db'
import { feedIdFor, feedIndex, feedSeries, type FeedIndex } from './core/sources/feed'
import { eurostatHicp } from './core/sources/eurostat'
import type { Series } from './core/sources/types'
import type { Price } from './core/types'

const f = (url: string) => fetch(url)
/** Indeks sprawdzamy zawsze na serwerze (bez kopii przeglądarki) – po dociągnięciu historii widać zmiany od razu. */
const fresh = (url: string) => fetch(url, { cache: 'no-cache' })
let indexP: Promise<FeedIndex | null> | null = null
const mem = new Map<string, Promise<Series | null>>()
/** Po błędzie tego samego zasobu automatyczne próby czekają 5 minut; ręczne odświeżenie pomija odstęp (#32 B). */
export const RETRY_MS = 5 * 60_000
const failedAt = new Map<string, number>()
/** Zasoby, dla których w tym odświeżeniu pokazujemy starą kopię zamiast świeżych danych. */
const stale = new Set<string>()
let force = false
const blocked = (res: string) => !force && Date.now() - (failedAt.get(res) ?? -Infinity) < RETRY_MS
const failed = (res: string) => { failedAt.set(res, Date.now()); stale.add(res) }
const fine = (res: string) => { failedAt.delete(res); stale.delete(res) }

export function loadIndex() {
  // błąd sieci nie jest zapamiętywany na całą sesję – kolejna próba po odstępie albo na żądanie użytkownika (#32)
  const cached = () => getMeta<FeedIndex | null>('feedIndex', null)
  if (!indexP && blocked('index')) { stale.add('index'); return cached() }
  return (indexP ??= (async () => {
    try { const i = await feedIndex(fresh); await setMeta('feedIndex', i); fine('index'); return i }
    catch { indexP = null; failed('index'); return cached() }
  })())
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
      if (cached && idx && !stale.has('index') && (cached as Series & { feedUpdated?: string }).feedUpdated === idx.updated) { fine(id); return cached }
      if (blocked(id)) { mem.delete(id); stale.add(id); return cached }
      const v = idx ? `?v=${encodeURIComponent(idx.updated)}` : ''
      try { const s = await feedSeries(id, u => f(u + v)); await setMeta(key, { ...s, feedUpdated: idx?.updated }); fine(id); return s }
      catch { mem.delete(id); failed(id); return cached }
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
  // ticker brokera inny niż nazwa z archiwum GPW (np. XTB: 11B.PL → 11BIT.WA) – tylko dla symboli z GPW albo bez giełdy
  const gpwLike = !symbol.includes('.') || /\.(PL|WA)$/i.test(symbol)
  return idx.items.find(i => i.label?.toUpperCase() === name && i.id.endsWith('.WA'))?.id
    ?? (gpwLike ? idx.items.find(i => i.ticker === name && i.id.endsWith('.WA'))?.id : undefined) ?? null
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

/** Symbole już uzgodnione w tym odświeżeniu – nowe symbole (np. po pierwszym imporcie) pobieramy od razu (#32). */
const synced = new Set<string>()
/** Ceny pozycji z pliku notowań, jeśli są nowsze niż zapisane. Cena nowsza albo ręczna z tej samej daty zostaje. */
export async function syncPrices(symbols: string[]) {
  // A03: najpierw zbieramy wszystkie nowe ceny, potem jeden zapis zbiorczy – każdy osobny zapis budził pełne przeliczenie portfela
  const found: { s: string; last: { date: string; value: number }; currency?: string }[] = []
  for (const s of symbols) {
    if (synced.has(s)) continue
    const id = await feedIdOf(s)
    if (!id) { if (!stale.has('index')) synced.add(s); continue } // nie ma go w pliku notowań – cena ręczna albo z raportu
    const series = await loadSeries(id)
    const last = series?.points.at(-1)
    if (stale.has(id) || stale.has('index')) continue // stara kopia podczas awarii to nie odświeżenie – spróbujemy ponownie
    synced.add(s)
    if (!series || !last) continue
    found.push({ s, last, currency: series.currency })
  }
  if (!found.length) return 0
  const current = await db.prices.bulkGet(found.map(x => x.s))
  const puts: Price[] = []
  found.forEach((x, i) => {
    const cur = current[i]
    if (cur && cur.asOf.slice(0, 10) >= x.last.date) return
    puts.push({ symbol: x.s, price: x.last.value, currency: x.currency ?? cur?.currency ?? 'PLN', asOf: x.last.date, source: 'notowania' })
  })
  if (puts.length) await db.prices.bulkPut(puts)
  return puts.length
}

export interface QuotesRefresh { ok: boolean; updated: number; at: string; failed: number }
/** Ostatnie w pełni udane odświeżenie notowań (ISO) – stara kopia użyta podczas awarii go nie przesuwa. */
export const QUOTES_KEY = 'quotesRefreshed'
/** Znacznik nowszego zestawu danych rynkowych, który czeka na wczytanie (czas jego powstania, ISO) – albo null. */
export const QUOTES_PENDING = 'quotesPending'
/**
 * Sprawdza, czy na serwerze jest nowszy plik notowań niż wczytany – bez zmiany cen. Otwarta aplikacja nie podmienia liczb
 * pod ręką użytkownika: pokazuje przycisk „Odśwież dane rynkowe”. Błąd sieci niczego nie zmienia.
 */
export async function checkNewQuotes(): Promise<string | null> {
  try {
    const i = await feedIndex(fresh), cur = await getMeta<FeedIndex | null>('feedIndex', null)
    const pending = cur && i.updated !== cur.updated ? i.updated : null
    await setMeta(QUOTES_PENDING, pending)
    return pending
  } catch { return null }
}
let running: Promise<QuotesRefresh> | null = null
/**
 * Jawne odświeżenie (#32 B): sprawdza nową wersję pliku notowań także dla znanych symboli.
 * `manual` (przycisk) pomija 5-minutowy odstęp po błędzie. Równoległe wywołania łączą się w jedno.
 */
export function refreshQuotes(symbols: string[], manual = false): Promise<QuotesRefresh> {
  return (running ??= (async () => {
    force = manual
    try {
      indexP = null; mem.clear(); synced.clear(); stale.clear()
      const updated = await syncPrices(symbols)
      const at = new Date().toISOString(), ok = stale.size === 0
      if (ok) { await setMeta(QUOTES_KEY, at); await setMeta(QUOTES_PENDING, null) }
      return { ok, updated, at, failed: [...stale].filter(x => x !== 'index').length }
    } finally { force = false; running = null }
  })())
}
/** Czy dziś (czas lokalny) było już udane odświeżenie – do ponowienia raz dziennie po powrocie do karty. */
/** Odstęp, po którym otwarta aplikacja sama sprawdza, czy jest nowsza wersja pliku notowań (plik powstaje kilka razy dziennie, po zamknięciu rynków). */
export const QUOTES_RECHECK_MS = 30 * 60_000
/** Czy od ostatniego udanego odświeżenia minął odstęp – wtedy sprawdzamy plik notowań ponownie (mały indeks; serie tylko gdy plik się zmienił). */
export const quotesDue = (last: string | null, now = new Date()) => !last || now.getTime() - new Date(last).getTime() >= QUOTES_RECHECK_MS
export const refreshedToday = (last: string | null, now = new Date()) => !!last && new Date(last).toDateString() === now.toDateString()
