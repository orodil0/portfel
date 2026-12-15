import { describe, it, expect } from 'vitest'
import { FX } from '../src/core/fx'
import { periodGain, pointAt, sampleDates, twr, valueSeries } from '../src/core/history'
import type { Tx } from '../src/core/types'

// Dane zmyślone, PLN.
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'A|1' }
const tx: Tx[] = [
  { ...b, date: '2026-01-01', type: 'DEPOSIT', amount: 1000 },
  { ...b, date: '2026-01-01', type: 'BUY', symbol: 'X', quantity: 10, price: 100 },
  { ...b, date: '2026-01-15', type: 'DEPOSIT', amount: 2200 },
  { ...b, date: '2026-01-15', type: 'BUY', symbol: 'X', quantity: 20, price: 110 },
]
const px = [{ date: '2026-01-01', value: 100 }, { date: '2026-01-08', value: 110 }, { date: '2026-01-15', value: 110 }, { date: '2026-01-22', value: 121 }]
const priceAt = (s: string, d: string) => (s === 'X' ? { value: pointAt(px, d)!, currency: 'PLN' } : null)

describe('historia wyceny i TWR', () => {
  it('daty co tydzień i cena z ostatniego dnia', () => {
    expect(sampleDates('2026-01-01', '2026-01-20')).toEqual(['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-20'])
    expect(pointAt(px, '2026-01-10')).toBe(110)
    expect(pointAt(px, '2025-12-31')).toBeNull()
  })
  it('TWR nie zależy od dopłat: +10% i +10% = +21%', () => {
    const { points } = valueSeries(tx, () => true, priceAt, new FX({}, {}), sampleDates('2026-01-01', '2026-01-22'), true)
    expect(points.map(p => Math.round(p.value))).toEqual([1000, 1100, 3300, 3630])
    expect(points[2].flow).toBe(2200)
    const r = twr(points)
    expect(r[r.length - 1].value).toBeCloseTo(21)
    expect(periodGain(points)).toBeCloseTo(3630 - 1000 - 2200)
  })
})
