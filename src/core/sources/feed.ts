import { getJson, type Fetcher, type Point, type Series } from './types'

/** Dzienny plik notowań budowany przez GitHub Actions (feed/build.mjs) i serwowany z tej samej domeny co aplikacja.
 *  Źródła: archiwum GPW (akcje, indeksy), FRED (S&P 500), Yahoo (ETF-y, zagranica) – w kolejności priorytetu. */
export interface FeedItem { /** Ticker używany przez brokerów, gdy różni się od identyfikatora (GPW: 11B → 11BIT.WA). */ ticker?: string; id: string; label: string; kind: 'akcja' | 'indeks' | 'inne'; currency: string | null; last?: Point }
/** Metoda ceny, której oczekuje aplikacja (#66) – zgodna z PRICE_METHOD w feed/parse.mjs. */
export const PRICE_METHOD = 2
export interface FeedIndex { updated: string; method?: number; count: number; items: FeedItem[]
  /** Jakość źródeł w przebiegu, który zbudował zestaw: 'ok' | 'częściowe' | 'niedostępne' dla archiwum GPW. */
  quality?: { gpw: string; gpwErrors?: number; gpwLast?: string | null; extraFresh?: number; extraTotal?: number; extraLast?: string | null; extraFailed?: number } }

const base = () => (import.meta as any).env?.BASE_URL ?? '/'
const fileId = (id: string) => id.replace(/[^A-Za-z0-9.^_-]/g, '_')

export async function feedIndex(f: Fetcher, root = base()): Promise<FeedIndex> {
  return getJson(f, `${root}data/q/index.json`)
}
export async function feedSeries(id: string, f: Fetcher, root = base()): Promise<Series> {
  const j = await getJson(f, `${root}data/q/${encodeURIComponent(fileId(id))}.json`)
  return { id: j.id, label: j.label, currency: j.currency ?? undefined, unit: j.kind === 'indeks' ? 'index' : 'price',
    points: (j.p ?? []).map(([date, value]: [string, number]) => ({ date, value })), source: j.source, fetchedAt: j.updated,
    ...(typeof j.method === 'number' ? { method: j.method } : {}), ...(Array.isArray(j.splits) && j.splits.length ? { splits: j.splits.map(([date, ratio]: [string, number]) => ({ date, ratio })) } : {}) }
}

/** Dopasowanie symbolu z importu brokera do pliku notowań: "CDR.PL" (XTB) → "CDR.WA", "MSFT.US" → "MSFT". */
export function feedIdFor(symbol: string): string[] {
  const s = symbol.toUpperCase().trim()
  const [root, sfx] = s.includes('.') ? [s.slice(0, s.lastIndexOf('.')), s.slice(s.lastIndexOf('.') + 1)] : [s, '']
  if (sfx === 'PL' || sfx === 'WA') return [`${root}.WA`]
  if (sfx === 'US') return [root]
  if (sfx === 'DE') return [`${root}.DE`]
  if (sfx === 'NL') return [`${root}.AS`]
  if (sfx === 'FR') return [`${root}.PA`]
  // symbol bez giełdy (mBank, PKO, wpis ręczny): najpierw GPW, potem instrument bez przyrostka (USA, indeksy), na końcu Xetra
  return sfx ? [s, root] : [`${s}.WA`, s, `${s}.DE`]
}

/** Wyszukiwanie identyfikatora notowań dla symbolu z importu – mapy zbudowane raz dla danej wersji listy (#32). */
export interface FeedLookup { /** Identyfikator w pliku notowań albo null. */ find(symbol: string): string | null; /** Wersja listy, dla której zbudowano mapy. */ version: string }

/** Wersja listy instrumentów: zmiana daty aktualizacji albo liczby pozycji oznacza nową listę. */
export const feedVersion = (idx: FeedIndex) => `${idx.updated}|${idx.items.length}`

/**
 * Buduje mapy raz na listę. Kolejność reguł bez zmian względem wyszukiwania liniowego:
 * 1) identyfikator wynikający z symbolu (pierwszy kandydat z `feedIdFor`, który jest na liście),
 * 2) nazwa skrócona z GPW (etykieta) – tylko instrumenty .WA, przy powtórzonej etykiecie pierwszy na liście,
 * 3) ticker brokera inny niż nazwa z archiwum GPW – tylko .WA i tylko dla symboli z GPW albo bez giełdy, pierwszy na liście.
 */
export function feedLookup(idx: FeedIndex): FeedLookup {
  const ids = new Set<string>(), byLabel = new Map<string, string>(), byTicker = new Map<string, string>()
  for (const i of idx.items) {
    ids.add(i.id)
    if (!i.id.endsWith('.WA')) continue
    const label = i.label?.toUpperCase()
    if (label !== undefined && !byLabel.has(label)) byLabel.set(label, i.id)
    if (i.ticker !== undefined && !byTicker.has(i.ticker)) byTicker.set(i.ticker, i.id)
  }
  return { version: feedVersion(idx), find(symbol) {
    const hit = feedIdFor(symbol).find(c => ids.has(c))
    if (hit) return hit
    const name = symbol.toUpperCase().replace(/\.(PL|WA)$/, '')
    const gpwLike = !symbol.includes('.') || /\.(PL|WA)$/i.test(symbol)
    return byLabel.get(name) ?? (gpwLike ? byTicker.get(name) : undefined) ?? null
  } }
}

export const FEED_BENCHMARKS = [
  { id: 'SP500', label: 'S&P 500 (indeks cenowy, bez dywidend)', currency: 'USD' },
  { id: 'WIG20', label: 'WIG20', currency: 'PLN' },
  { id: 'WIG20TR', label: 'WIG20TR (z dywidendami)', currency: 'PLN' },
] as const
