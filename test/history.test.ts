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

import { inCurrency } from '../src/core/history'
describe('#65: wartość i wpłaty w walucie widoku', () => {
  const eur = (d: string) => (d < '2026-10-01' ? 4 : 5) // zł za 1 EUR: 4 do końca września, potem 5
  const noPrice = () => null
  const fx = new FX({}, {}, null)
  const base: Tx[] = [
    { ...b, date: '2026-01-05', type: 'DEPOSIT', amount: 1000 },
    { ...b, date: '2026-01-06', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 10 }]
  const run = (extra: Tx[], dates: string[]) => { const pts = valueSeries([...base, ...extra], () => true, noPrice, fx, dates, true).points; return { pts, eur: inCurrency(pts, eur), pln: inCurrency(pts, () => 1) } }
  it('sam spadek kursu: 0 EUR przepływów i −50 EUR wyniku; w PLN oba składniki zerowe', () => {
    const { eur: e, pln } = run([], ['2026-09-16', '2026-11-01', '2026-12-16'])
    expect([e.value[0].value, e.value.at(-1)!.value]).toEqual([250, 200])
    expect(e.paid.at(-1)!.value - e.paid[0].value).toBe(0) // nie było wypłaty
    expect(e.value.at(-1)!.value - e.paid.at(-1)!.value).toBe(-50)
    expect([pln.paid.at(-1)!.value - pln.paid[0].value, pln.value.at(-1)!.value - pln.paid.at(-1)!.value]).toEqual([0, 0])
  })
  it('wpłata 100 zł po kursie 4 to 25 EUR także po zmianie kursu na 5; wypłata po kursie z dnia wypłaty', () => {
    const { eur: e } = run([{ ...b, date: '2026-09-20', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-10-10', type: 'WITHDRAWAL', amount: -50 }], ['2026-09-16', '2026-09-25', '2026-12-16'])
    expect(e.paid.map(p => p.value)).toEqual([250, 275, 265]) // +100/4, −50/5
  })
  it('przeciwne przepływy w jednej próbce z różnymi kursami; suma przepływów i wyniku = zmiana wartości', () => {
    const { eur: e } = run([{ ...b, date: '2026-09-20', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-10-10', type: 'WITHDRAWAL', amount: -100 }], ['2026-09-16', '2026-12-16'])
    const flows = e.paid[1].value - e.paid[0].value, result = e.value[1].value - e.paid[1].value
    expect(flows).toBe(5) // +25 EUR i −20 EUR, choć w zł przepływy się znoszą
    expect(flows + result).toBeCloseTo(e.value[1].value - e.value[0].value)
  })
  it('brak kursu w okresie: wyjątek zamiast liczby (prezentacja niepełna)', () => {
    const { pts } = run([], ['2026-09-16', '2026-12-16'])
    expect(() => inCurrency(pts, () => { throw new Error('Brak kursu EUR') })).toThrow(/Brak kursu/)
  })
})
