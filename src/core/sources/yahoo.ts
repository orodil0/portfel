import { getJson, today, type Fetcher, type Series, type SeriesSource } from './types'

/** Notowania przez WŁASNY serwer pośredniczący (Yahoo nie pozwala na zapytania z przeglądarki).
 *  proxyBase np. https://portfel-quotes.<konto>.workers.dev — kod serwera: worker/quotes.js. Źródło nieoficjalne. */
export function yahooViaProxy(proxyBase: string): SeriesSource {
  return {
    id: 'yahoo-proxy', label: 'Notowania (Yahoo przez serwer pośredniczący)',
    async series(symbol: string, from: string, f: Fetcher): Promise<Series> {
      const p1 = Math.floor(Date.parse(from) / 1000), p2 = Math.floor(Date.now() / 1000)
      const j = await getJson(f, `${proxyBase.replace(/\/$/, '')}/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`)
      return parseYahooChart(j, symbol)
    },
  }
}
export function parseYahooChart(j: any, symbol: string): Series {
  const r = j?.chart?.result?.[0]
  if (!r) throw new Error(`Brak danych dla ${symbol}: ${j?.chart?.error?.description ?? 'nieznany błąd'}`)
  const close: (number | null)[] = r.indicators?.adjclose?.[0]?.adjclose ?? r.indicators?.quote?.[0]?.close ?? []
  const points = (r.timestamp ?? []).map((t: number, i: number) => ({ date: new Date(t * 1000).toISOString().slice(0, 10), value: close[i] }))
    .filter((p: any) => p.value != null)
  return { id: `Y:${symbol}`, label: symbol, currency: r.meta?.currency, unit: 'price', points, source: 'Yahoo Finance (nieoficjalne)', fetchedAt: today() }
}

/** Benchmarki w aplikacji. WIG20 jako indeks nie ma historii w Yahoo, więc używamy ETF Beta WIG20TR (z dywidendami). */
export const BENCHMARKS = [
  { id: 'sp500', label: 'S&P 500', symbol: '^GSPC', currency: 'USD' },
  { id: 'wig20', label: 'WIG20 (ETF Beta WIG20TR)', symbol: 'ETFBW20TR.WA', currency: 'PLN' },
  { id: 'msci', label: 'MSCI World (IWDA)', symbol: 'IWDA.AS', currency: 'EUR' },
] as const
