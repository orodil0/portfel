import { describe, expect, it } from 'vitest'
import { eurostatHicp, cumulativeInflation, parseJsonStat } from '../src/core/sources/eurostat'
import type { Fetcher } from '../src/core/sources/types'

const mock = (body: any, seen: string[] = []): Fetcher => async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } }

// Kształty odpowiedzi skopiowane z prawdziwych zapytań 15.12.2026.
const hicp = { dimension: { time: { category: { index: { '2025-12': 0, '2026-01': 1, '2026-10': 2, '2026-11': 3 } } } }, value: { 0: 100.67, 1: 101.41, 2: 104.26 } }

describe('konektory danych', () => {
  it('Eurostat HICP: pomija brakujące miesiące i liczy skumulowaną inflację', async () => {
    const seen: string[] = []
    const s = await eurostatHicp.series('PL', '2025-12-15', mock(hicp, seen))
    expect(seen[0]).toContain('coicop18=TOTAL&unit=I25&sinceTimePeriod=2025-12')
    expect(s.points.map(p => p.date)).toEqual(['2025-12', '2026-01', '2026-10'])
    expect(cumulativeInflation(s.points, '2025-12-31', '2026-10-31')).toBeCloseTo((104.26 / 100.67 - 1) * 100, 1)
    expect(parseJsonStat({})).toEqual([])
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
