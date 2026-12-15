import { getJson, today, type Fetcher, type Series, type SeriesSource } from './types'

/** Kryptowaluty w PLN (CoinGecko, darmowe API bez klucza, limit ok. 5–30 zapytań/min). */
export const coingecko: SeriesSource = {
  id: 'coingecko', label: 'CoinGecko',
  async series(coinId: string, from: string, f: Fetcher): Promise<Series> {
    const days = Math.max(1, Math.ceil((Date.now() - Date.parse(from)) / 864e5))
    const j = await getJson(f, `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=pln&days=${Math.min(days, 365)}&interval=daily`)
    const byDay = new Map<string, number>()
    for (const [ts, v] of j.prices ?? []) byDay.set(new Date(ts).toISOString().slice(0, 10), v)
    return { id: `CG:${coinId}`, label: coinId, currency: 'PLN', unit: 'price', points: [...byDay].map(([date, value]) => ({ date, value })), source: 'CoinGecko', fetchedAt: today() }
  },
}
