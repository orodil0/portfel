import { describe, expect, it } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { twr, valueSeries } from '../src/core/history'
import type { Account, Tx } from '../src/core/types'

// #63 wariant B: wykres wartości i silnik podatkowy korzystają z tych samych partii FIFO. Dane fikcyjne, PLN, bez notowań.
const acc = (key: string): Account => ({ key, broker: key, number: '1', label: key, wrapper: 'Zwykły' })
const accounts = new Map(['A|1', 'B|1'].map(k => [k, acc(k)]))
const b = { currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, {})
const open = (account: string, price: number, date = '2026-01-02', quantity = 1): Tx => ({ ...b, account, date, type: 'BUY', symbol: 'ABC', quantity, price, source: 'opening' })
const sell = (account: string, price: number, date = '2026-02-02', quantity = 1): Tx => ({ ...b, account, date, type: 'SELL', symbol: 'ABC', quantity, price })
const dates = ['2026-01-03', '2026-02-03']
const none = () => null
const values = (tx: Tx[], keep: (a: string) => boolean = () => true, priceAt: Parameters<typeof valueSeries>[2] = none) => valueSeries(tx, keep, priceAt, fx, dates, true).points.map(p => p.value)
const remainingCost = (tx: Tx[]) => new TaxEngine(tx, accounts, fx, new Map(), []).holdings('2026-02-03').reduce((s, h) => s + h.cost, 0)

describe('#63: wspólne partie FIFO w wykresie wartości', () => {
  it('sprzedaż na A nie zmienia kosztu na B: 400 → 400 zł, kontrolne 0% (nie −25%)', () => {
    for (const tx of [[open('A|1', 100), open('B|1', 300), sell('A|1', 100)], [open('B|1', 300), open('A|1', 100), sell('A|1', 100)]]) {
      expect(values(tx)).toEqual([400, 400])
      expect(values(tx, a => a === 'A|1')).toEqual([100, 100])
      expect(values(tx, a => a === 'B|1')).toEqual([300, 300])
      expect(twr(valueSeries(tx, () => true, none, fx, dates, true).points).at(-1)!.value).toBeCloseTo(0)
    }
  })

  it('dwie partie 100 i 300 zł na jednym rachunku, sprzedaż pierwszej: zostaje 300 (FIFO), zgodnie z kosztem w tabeli pozycji', () => {
    const tx = [open('A|1', 100, '2026-01-01'), open('A|1', 300, '2026-01-02'), sell('A|1', 100)]
    expect(values(tx)).toEqual([400, 400]) // 300 zł papierów + 100 zł gotówki
    expect(valueSeries(tx, () => true, none, fx, dates, true).points[1].atCost).toBe(300)
    expect(remainingCost(tx)).toBe(300)
  })

  it('częściowa sprzedaż: koszt pozostałych partii taki sam jak w silniku podatkowym', () => {
    const tx = [open('A|1', 100, '2026-01-01', 2), open('A|1', 300, '2026-01-02', 2), sell('A|1', 150, '2026-02-02', 3)]
    const pt = valueSeries(tx, () => true, none, fx, dates, true).points[1]
    expect(pt.atCost).toBe(remainingCost(tx)); expect(pt.atCost).toBe(300)
    expect(pt.value).toBe(300 + 450)
  })

  it('cena pojawia się w połowie okresu: punkt bez notowania po koszcie (oznaczony), punkt z notowaniem po cenie', () => {
    const tx = [open('A|1', 100), open('B|1', 300)]
    const pts = valueSeries(tx, () => true, (_s, d) => (d >= '2026-02-01' ? { value: 250, currency: 'PLN' } : null), fx, dates, true).points
    expect(pts.map(p => [p.value, p.atCost])).toEqual([[400, 400], [500, undefined]])
  })

  it('szacunek liniowy liczony osobno dla każdej partii, od dnia jej zakupu', () => {
    const tx = [open('A|1', 100, '2026-01-01'), open('A|1', 100, '2026-01-21')]
    const last = () => ({ value: 200, currency: 'PLN', date: '2026-02-10' })
    const [mid] = valueSeries(tx, () => true, none, fx, ['2026-01-21'], true, last).points
    expect(mid.value).toBeCloseTo(100 + 100 * (20 / 40) + 100) // druga partia w dniu zakupu = koszt
  })

  it('sprzedaż bez kupna w rejestrze nie tworzy ujemnej pozycji', () => {
    expect(values([sell('A|1', 100)], () => true, () => ({ value: 100, currency: 'PLN' }))).toEqual([0, 100])
  })
})
