import { getJson, today, type Fetcher, type Series, type SeriesSource } from './types'

/** Inflacja HICP (Eurostat, ECOICOP 2, indeks 2025=100). Dane miesięczne, opóźnienie ok. 1,5 miesiąca.
 *  Uwaga: HICP to nie to samo co CPI z GUS; różnica zwykle kilka dziesiątych pp rocznie. */
const BASE = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr'

export function parseJsonStat(j: any): { date: string; value: number }[] {
  const idx: Record<string, number> = j?.dimension?.time?.category?.index ?? {}
  const val: Record<string, number> = j?.value ?? {}
  return Object.entries(idx).filter(([, i]) => val[i] != null).map(([t, i]) => ({ date: t, value: val[i] })).sort((a, b) => a.date.localeCompare(b.date))
}

export const eurostatHicp: SeriesSource = {
  id: 'eurostat-hicp', label: 'Inflacja HICP (Eurostat)',
  async series(geo = 'PL', from: string, f: Fetcher): Promise<Series> {
    const j = await getJson(f, `${BASE}?geo=${encodeURIComponent(geo)}&coicop18=TOTAL&unit=I25&sinceTimePeriod=${from.slice(0, 7)}`)
    return { id: `HICP:${geo}`, label: `Inflacja ${geo}`, unit: 'index', points: parseJsonStat(j), source: 'Eurostat prc_hicp_minr', fetchedAt: today() }
  },
}

/** Skumulowana inflacja między dwiema datami (liniowo wewnątrz miesiąca; ostatni znany miesiąc przedłużony). */
export function cumulativeInflation(points: { date: string; value: number }[], from: string, to: string): number {
  if (points.length < 2) return NaN
  const at = (d: string) => {
    const ym = d.slice(0, 7)
    let i = points.findIndex(p => p.date >= ym)
    if (i === -1) return points[points.length - 1].value
    if (i === 0) return points[0].value
    const day = Number(d.slice(8, 10) || 15), t = Math.min(1, day / 30)
    return points[i - 1].value + (points[i].value - points[i - 1].value) * t
  }
  return (at(to) / at(from) - 1) * 100
}
