import { describe, expect, it } from 'vitest'
import { bondTx, bondValueAt, reportBondLots } from '../src/core/bondLots'
import { flowDays, twr, valueSeries } from '../src/core/history'
import type { Holding } from '../src/core/tax'

const fx = { rate: () => 1 } as any
const h = (x: Partial<Holding>): Holding => ({ account: 'R', symbol: 'EDO0134', quantity: 10, cost: 1000, value: 1200, gain: 200, fromReport: '2025-12-31', firstLot: '2024-01-01', ...x } as Holding)

describe('obligacje z raportu: zakup z nazwy serii', () => {
  it('bierze tylko obligacje z raportu, ze znaną wartością, z rachunków bez potwierdzonych wpłat', () => {
    const lots = reportBondLots([h({}), h({ symbol: 'ETFX' }), h({ account: 'Z' }), h({ symbol: 'TOS0128', value: null, gain: null }), h({ symbol: 'COI0130', fromReport: undefined })], new Set(['R']), '2026-01-01')
    expect(lots).toEqual([{ account: 'R', symbol: 'EDO0134', bought: '2024-01-01', quantity: 10, cost: 1000, value: 1200 }])
  })
  it('pomija obligację „kupioną” dziś albo w przyszłości (nie ma okresu do rozłożenia)', () => {
    expect(reportBondLots([h({ firstLot: '2026-01-01' })], new Set(['R']), '2026-01-01')).toEqual([])
  })
  it('wartość rośnie równomiernie od kosztu do dzisiejszej wyceny, przed zakupem 0', () => {
    const lots = reportBondLots([h({})], new Set(['R']), '2026-01-01')
    expect(bondValueAt(lots, 'R', '2023-12-31', '2026-01-01')).toBe(0)
    expect(bondValueAt(lots, 'R', '2024-01-01', '2026-01-01')).toBe(1000)
    expect(bondValueAt(lots, 'R', '2025-01-01', '2026-01-01')).toBeCloseTo(1100, 0)
    expect(bondValueAt(lots, 'R', '2026-01-01', '2026-01-01')).toBe(1200)
    expect(bondValueAt(lots, 'inny', '2025-01-01', '2026-01-01')).toBe(0)
  })
  it('w serii wartości zakup jest wniesieniem kapitału, wynik to sam przyrost, a model nie liczy się do szacunków', () => {
    const lots = reportBondLots([h({})], new Set(['R']), '2026-01-01'), tx = bondTx(lots)
    expect(flowDays(tx, () => true)).toEqual(['2024-01-01'])
    const dates = ['2023-12-31', '2024-01-01', '2025-01-01', '2026-01-01']
    const last = () => ({ value: 120, currency: 'PLN', date: '2026-01-01' })
    const priceAt = (_s: string, d: string) => d === '2026-01-01' ? { value: 120, currency: 'PLN' } : null
    const vs = valueSeries(tx, () => true, priceAt, fx, dates, true, last, () => true)
    expect(vs.points.map(p => Math.round(p.value))).toEqual([0, 1000, 1100, 1200])
    expect(vs.points[1].flow).toBe(1000)
    expect(vs.atCost).toEqual([])
    expect(vs.points.every(p => !p.atCost)).toBe(true)
    expect(twr(vs.points).at(-1)!.value).toBeCloseTo(20, 1)
    // bez oznaczenia „model” ten sam walor liczy się do udziału szacunków
    expect(valueSeries(tx, () => true, priceAt, fx, dates, true, last).atCost).toEqual(['EDO0134'])
  })
})
