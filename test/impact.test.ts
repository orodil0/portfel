/** 13b: wpływ waloru na wynik okresu liczony z operacji okresu. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { FX } from '../src/core/fx'
import { periodGain, pointAt, positionImpacts, sampleDates, valueSeries } from '../src/core/history'
import type { Tx } from '../src/core/types'

const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'A|1' }
const series = (rows: Record<string, [string, number][]>) => (s: string, d: string) => {
  const pts = (rows[s] ?? []).map(([date, value]) => ({ date, value })), v = pointAt(pts, d)
  return v === null ? null : { value: v, currency: s === 'USD.X' ? 'USD' : 'PLN' }
}

describe('13b: wpływ na wynik z operacji okresu', () => {
  // przed okresem: 10 szt. X po 100 i 5 szt. Z po 200. W okresie: dokupienie 10 X po 120 (prowizja 5), sprzedaż 5 X po 130 (prowizja 3),
  // dywidenda X 40 z podatkiem 8, kupno i sprzedaż całego Y (10 × 50 → 10 × 45), sprzedaż całego Z po 210, opłata 12, odsetki 4.
  const tx: Tx[] = [
    { ...b, date: '2026-01-02', type: 'DEPOSIT', amount: 10_000 },
    { ...b, date: '2026-01-05', type: 'BUY', symbol: 'X', quantity: 10, price: 100 },
    { ...b, date: '2026-01-05', type: 'BUY', symbol: 'Z', quantity: 5, price: 200 },
    { ...b, date: '2026-02-03', type: 'BUY', symbol: 'X', quantity: 10, price: 120, fee: 5 },
    { ...b, date: '2026-02-10', type: 'SELL', symbol: 'X', quantity: 5, price: 130, fee: 3 },
    { ...b, date: '2026-02-12', type: 'DIVIDEND', symbol: 'X', amount: 40 },
    { ...b, date: '2026-02-12', type: 'WHT', symbol: 'X', amount: -8 },
    { ...b, date: '2026-02-05', type: 'BUY', symbol: 'Y', quantity: 10, price: 50 },
    { ...b, date: '2026-02-20', type: 'SELL', symbol: 'Y', quantity: 10, price: 45 },
    { ...b, date: '2026-02-18', type: 'SELL', symbol: 'Z', quantity: 5, price: 210 },
    { ...b, date: '2026-02-15', type: 'FEE', amount: -12 },
    { ...b, date: '2026-02-16', type: 'INTEREST', amount: 4 },
    { ...b, date: '2026-02-17', type: 'DEPOSIT', amount: 500 },
  ]
  const priceAt = series({ X: [['2026-01-05', 100], ['2026-02-01', 110], ['2026-02-28', 125]], Y: [['2026-02-05', 50], ['2026-02-28', 45]], Z: [['2026-01-05', 200], ['2026-02-01', 205], ['2026-02-28', 215]] })
  const fx = new FX({}, {})
  const { points } = valueSeries(tx, () => true, priceAt, fx, sampleDates('2026-02-01', '2026-02-28', 1), true)
  const r = positionImpacts(tx, () => true, fx, points)
  const of = (s: string) => r.rows.find(x => x.symbol === s)!

  it('dokupienie i częściowa sprzedaż: X = 15 × 125 − 10 × 110 − 1205 + 647 + 32 = 249', () => {
    expect(of('X')).toMatchObject({ start: 1100, end: 1875, bought: 1205, sold: 647, income: 32, opened: false, closed: false })
    expect(of('X').impact).toBeCloseTo(249, 6)
    // nie jest to „dzisiejsza wartość × stopa z okresu”: 1875 × (125/110 − 1) = 255,68
    expect(Math.abs(of('X').impact - 1875 * (125 / 110 - 1))).toBeGreaterThan(5)
  })
  it('kupiony i sprzedany w całości w okresie zostaje w rankingu: Y = −500 + 450 = −50', () => {
    expect(of('Y')).toMatchObject({ start: 0, end: 0, opened: true, closed: true })
    expect(of('Y').impact).toBeCloseTo(-50, 6)
  })
  it('sprzedany w całości w okresie: Z = 0 − 5 × 205 + 1050 = 25', () => {
    expect(of('Z')).toMatchObject({ start: 1025, end: 0, closed: true, opened: false })
    expect(of('Z').impact).toBeCloseTo(25, 6)
  })
  it('suma wpływów + opłaty i odsetki = wynik w okresie; w samych złotych bez różnic kursowych', () => {
    expect(r.other).toBeCloseTo(-8, 6)
    expect(r.fxCash).toBeCloseTo(0, 6)
    expect(r.total).toBeCloseTo(periodGain(points), 9)
    expect(r.rows.reduce((s, x) => s + x.impact, 0) + r.other + r.fxCash).toBeCloseTo(r.total, 6)
    expect(r.total).toBeCloseTo(249 - 50 + 25 - 8, 6)
    expect(r.rows.map(x => x.symbol)).toEqual(['X', 'Z', 'Y'])
  })
  it('gotówka w walucie: zmiana kursu jest osobną pozycją, a nie wpływem waloru', () => {
    const usd = { ...b, currency: 'USD' }
    const t: Tx[] = [
      { ...usd, date: '2026-01-02', type: 'DEPOSIT', amount: 300 },
      { ...usd, date: '2026-01-05', type: 'BUY', symbol: 'USD.X', quantity: 1, price: 100 },
    ]
    const f = new FX({ USD: { '2026-01-02': 4, '2026-01-05': 4, '2026-02-01': 4, '2026-02-28': 5 } }, {})
    const p = valueSeries(t, () => true, series({ 'USD.X': [['2026-01-05', 100], ['2026-02-28', 110]] }), f, ['2026-02-01', '2026-02-28'], true).points
    const x = positionImpacts(t, () => true, f, p)
    // walor: 110 × 5 − 100 × 4 = 150; gotówka 200 USD: (5 − 4) × 200 = 200
    expect(x.rows[0].impact).toBeCloseTo(150, 6)
    expect(x.other).toBe(0)
    expect(x.fxCash).toBeCloseTo(200, 6)
    expect(x.total).toBeCloseTo(350, 6)
  })
  it('papiery wniesione bilansem otwarcia w okresie liczą się od wartości wniesienia', () => {
    const t: Tx[] = [{ ...b, date: '2026-02-10', type: 'BUY', symbol: 'X', quantity: 2, price: 100, source: 'opening' as Tx['source'] }]
    const p = valueSeries(t, () => true, series({ X: [['2026-02-01', 100], ['2026-02-28', 130]] }), fx, ['2026-02-01', '2026-02-28'], true).points
    const x = positionImpacts(t, () => true, fx, p)
    expect(x.rows[0]).toMatchObject({ bought: 200, end: 260, opened: true })
    expect(x.rows[0].impact).toBeCloseTo(60, 6)
    expect(x.total).toBeCloseTo(60, 6)
  })
  it('za krótka seria: brak wyników', () => expect(positionImpacts(tx, () => true, fx, points.slice(0, 1))).toEqual({ rows: [], other: 0, fxCash: 0, total: 0 }))
})
