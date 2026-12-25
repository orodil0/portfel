/** Dzienny plik notowań w aplikacji: pobieranie, pamięć podręczna w IndexedDB i ceny bieżące pozycji. */
import { db, FEED_PRICE_SOURCE, getMeta, setMeta } from './db'
import { isPartId } from './core/paperId'
import { feedIndex, feedLookup, feedSeries, feedVersion, type FeedIndex, type FeedLookup } from './core/sources/feed'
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

export const badKey = (id: string, date: string) => `${id}§${date}`
/** Szereg z pliku notowań bez kursów oznaczonych przez użytkownika jako błędne. */
export async function loadSeries(id: string): Promise<Series | null> {
  const [s, bad] = await Promise.all([rawSeries(id), getMeta<string[]>('badQuotes', [])])
  return s && bad.length ? { ...s, points: s.points.filter(p => !bad.includes(badKey(s.id, p.date))) } : s
}

/** Ukrywa kurs: także zapisaną cenę bieżącą, jeśli pochodzi z tego punktu. Zwraca cofnięcie. */
export async function markBadQuote(id: string, date: string, symbols: string[]) {
  const key = badKey(id, date)
  await setMeta('badQuotes', [...new Set([...(await getMeta<string[]>('badQuotes', [])), key])])
  const last = (await loadSeries(id))?.points.at(-1)
  const before = (await db.prices.bulkGet(symbols)).filter((c): c is Price => !!c && c.source === FEED_PRICE_SOURCE && c.asOf.slice(0, 10) === date)
  if (last && before.length) await db.prices.bulkPut(before.map(c => ({ ...c, price: last.value, asOf: last.date })))
  return async () => { await restoreQuote(key); if (before.length) await db.prices.bulkPut(before) }
}
export async function restoreQuote(key: string) {
  await setMeta('badQuotes', (await getMeta<string[]>('badQuotes', [])).filter(k => k !== key))
  // cena bieżąca wróci z pliku przy tym samym odświeżeniu, jeśli przywrócony kurs jest najnowszy
  synced.clear()
}

/** Szereg z pliku notowań; offline – ostatnia zapisana kopia. */
function rawSeries(id: string): Promise<Series | null> {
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

let lookup: FeedLookup | null = null
/** #68 B: symbole notowań wydzielonych walorów (ustawiane przy budowie modelu). Zmiana symbolu każe pobrać cenę od nowa. */
let quotes = new Map<string, string>()
export function setQuoteSymbols(next: Map<string, string>) {
  for (const id of new Set([...quotes.keys(), ...next.keys()])) if (quotes.get(id) !== next.get(id)) synced.delete(id)
  quotes = next
}
/** Identyfikator w pliku notowań dla symbolu z importu (null, gdy go nie ma). Mapy wyszukiwania powstają raz na wersję listy (#32). */
export async function feedIdOf(symbol: string): Promise<string | null> {
  // #68 B: wydzielony walor ma notowania tylko pod własnym symbolem notowań; notowania symbolu z pliku należą do drugiego waloru
  if (isPartId(symbol)) { const q = quotes.get(symbol); if (!q) return null; symbol = q }
  const idx = await loadIndex()
  if (!idx) return null
  // nowa lista (także kopia offline innej wersji) wymienia mapy; ta sama wersja ich nie buduje ponownie
  if (lookup?.version !== feedVersion(idx)) lookup = feedLookup(idx)
  return lookup.find(symbol)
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
    puts.push({ symbol: x.s, price: x.last.value, currency: x.currency ?? cur?.currency ?? 'PLN', asOf: x.last.date, source: FEED_PRICE_SOURCE })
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
