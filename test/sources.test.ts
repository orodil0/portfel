import { describe, expect, it } from 'vitest'
import { eurostatHicp, cumulativeInflation, parseJsonStat } from '../src/core/sources/eurostat'
import { ecbFx, crossToPln } from '../src/core/sources/ecb'
import { coingecko } from '../src/core/sources/coingecko'
import { parseYahooChart, yahooViaProxy } from '../src/core/sources/yahoo'
import { periodReturn } from '../src/core/sources/benchmark'
import type { Fetcher } from '../src/core/sources/types'

const mock = (body: any, seen: string[] = []): Fetcher => async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } }

// Kształty odpowiedzi skopiowane z prawdziwych zapytań 15.12.2026.
const hicp = { dimension: { time: { category: { index: { '2025-12': 0, '2026-01': 1, '2026-10': 2, '2026-11': 3 } } } }, value: { 0: 100.67, 1: 101.41, 2: 104.26 } }
const ecb = { dataSets: [{ series: { '0:0:0:0:0': { observations: { 0: [1.088, 0], 1: [1.0855, 0], 2: [1.082, 0] } } } }],
  structure: { dimensions: { observation: [{ values: [{ id: '2026-12-09' }, { id: '2026-12-10' }, { id: '2026-12-11' }] }] } } }
const cg = { prices: [[1797120000000, 197076.12], [1797206400000, 197085.44], [1797344700000, 187874.03]] }
const yahoo = { chart: { result: [{ meta: { currency: 'PLN' }, timestamp: [1797062400, 1797148800, 1797235200],
  indicators: { quote: [{ close: [300, null, 301.1] }], adjclose: [{ adjclose: [299, null, 301.1] }] } }] } }

describe('konektory danych', () => {
  it('Eurostat HICP: pomija brakujące miesiące i liczy skumulowaną inflację', async () => {
    const seen: string[] = []
    const s = await eurostatHicp.series('PL', '2025-12-15', mock(hicp, seen))
    expect(seen[0]).toContain('coicop18=TOTAL&unit=I25&sinceTimePeriod=2025-12')
    expect(s.points.map(p => p.date)).toEqual(['2025-12', '2026-01', '2026-10'])
    expect(cumulativeInflation(s.points, '2025-12-31', '2026-10-31')).toBeCloseTo((104.26 / 100.67 - 1) * 100, 1)
    expect(parseJsonStat({})).toEqual([])
  })
  it('EBC: kursy dzienne i kurs krzyżowy', async () => {
    const s = await ecbFx.series('USD', '2026-12-09', mock(ecb))
    expect(s.points).toEqual([{ date: '2026-12-09', value: 1.088 }, { date: '2026-12-10', value: 1.0855 }, { date: '2026-12-11', value: 1.082 }])
    expect(crossToPln(4.22, 1.082)).toBeCloseTo(3.9, 2)
  })
  it('CoinGecko: jeden punkt na dzień', async () => {
    const s = await coingecko.series('bitcoin', '2026-12-12', mock(cg))
    expect(s.points.length).toBe(3)
    expect(s.currency).toBe('PLN')
  })
  it('Yahoo przez proxy: cena skorygowana, bez pustych dni, adres serwera pośredniczącego', async () => {
    const seen: string[] = []
    const s = await yahooViaProxy('https://x.workers.dev/').series('CDR.WA', '2026-12-10', mock(yahoo, seen))
    expect(seen[0]).toMatch(/^https:\/\/x\.workers\.dev\/chart\/CDR\.WA\?period1=\d+&period2=\d+&interval=1d$/)
    expect(s.points.map(p => p.value)).toEqual([299, 301.1])
    expect(() => parseYahooChart({ chart: { error: { description: 'No data' } } }, 'X')).toThrow('No data')
  })
  it('wynik benchmarku w PLN za okres', () => {
    const pts = [{ date: '2026-12-01', value: 100 }, { date: '2026-12-10', value: 110 }]
    expect(periodReturn(pts, '2026-12-01', '2026-12-15')).toBeCloseTo(10)
    expect(periodReturn(pts, '2026-12-01', '2026-12-15', d => (d === '2026-12-01' ? 4 : 3.8))).toBeCloseTo(4.5)
  })
})

import { feedSeries, feedIdFor } from '../src/core/sources/feed'
describe('plik notowań w aplikacji', () => {
  it('czyta szereg i mapuje symbole z importu', async () => {
    const seen: string[] = []
    const s = await feedSeries('CDR.WA', mock({ id: 'CDR.WA', label: 'CDPROJEKT', kind: 'akcja', currency: 'PLN', source: 'GPW', updated: '2026-12-15', p: [['2026-12-11', 295.3]] }, seen), '/portfel/')
    expect(seen[0]).toBe('/portfel/data/q/CDR.WA.json')
    expect(s.points).toEqual([{ date: '2026-12-11', value: 295.3 }])
    expect(feedIdFor('CDR.PL')).toEqual(['CDR.WA'])
    expect(feedIdFor('MSFT.US')).toEqual(['MSFT'])
    expect(feedIdFor('IWDA.NL')).toEqual(['IWDA.AS'])
  })
})
