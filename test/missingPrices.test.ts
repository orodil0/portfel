import { describe, expect, it } from 'vitest'
import { buildManualReport, type ManualRow } from '../src/core/manualReport'
import { reportHoldings } from '../src/core/reports'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Price } from '../src/core/types'
import { missingOf } from '../src/ui/Prices'

const a: Account = { key: 'Bossa|1', broker: 'Bossa', number: '1', label: 'Bossa', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const row = (p: Partial<ManualRow>): ManualRow => ({ kind: 'units', symbol: 'X', name: 'X', quantity: 10, price: null, currency: 'PLN', cost: null, ...p })
const fx = new FX({}, { EUR: 4.3 })
const engine = new TaxEngine([], new Map([[a.key, a]]), fx, new Map(), [])
const px = (p: Partial<Price>): Map<string, Price> => new Map([['X', { symbol: 'X', price: 12, currency: 'PLN', asOf: '2026-12-16', source: 'ręcznie', ...p }]])

describe('brakujące ceny do uzupełnienia na miejscu', () => {
  it('pozycja z raportu bez ceny trafia do tabeli brakujących', () => {
    const s = buildManualReport(a, '2026-12-01', [row({}), row({ symbol: 'Y', name: 'Y', price: 5 })], null, undefined, '2026-12-16')
    const m = missingOf(reportHoldings(s, engine, fx))
    expect(m.map(x => x.symbol)).toEqual(['X'])
    expect(m[0].quantity).toBe(10)
  })
  it('wpisana cena wycenia pozycję z raportu (także w walucie) i znika z tabeli', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ cost: 100 })], null, undefined, '2026-12-16')
    const [h] = reportHoldings(s, engine, fx, px({}))
    expect(h.value).toBe(120)
    expect(h.gain).toBe(20)
    const [e] = reportHoldings(s, engine, fx, px({ currency: 'EUR', price: 2 }), '2026-12-16')
    expect(e.value).toBeCloseTo(86)
    expect(missingOf([h, e])).toEqual([])
  })
  it('ten sam symbol na kilku rachunkach = jeden wiersz', () => {
    const s1 = buildManualReport(a, '2026-12-01', [row({})], null, undefined, '2026-12-16')
    const s2 = buildManualReport({ ...a, key: 'Bossa|2', label: 'Bossa 2' }, '2026-12-01', [row({ quantity: 5 })], null, undefined, '2026-12-16')
    const m = missingOf([...reportHoldings(s1, engine, fx), ...reportHoldings(s2, engine, fx)])
    expect(m).toHaveLength(1)
    expect(m[0].quantity).toBe(15)
  })
})
import { guessCurrency } from '../src/ui/Prices'
describe('waluta podpowiadana dla brakującej ceny', () => {
  it('z końcówki symbolu', () => { expect(guessCurrency('ANT.US')).toBe('USD'); expect(guessCurrency('SAP.DE')).toBe('EUR'); expect(guessCurrency('CDR.PL')).toBe('PLN'); expect(guessCurrency('PKOBP')).toBe('PLN') })
})
import { costKey } from '../src/core/reports'
describe('koszt zakupu wpisany dla pozycji z raportu', () => {
  it('łączny koszt daje zysk; bez wpisu koszt nieznany', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ price: 15 })], null, undefined, '2026-12-16')
    expect(reportHoldings(s, engine, fx)[0].gain).toBeNull()
    const [h] = reportHoldings(s, engine, fx, undefined, '2026-12-16', { [costKey(a.key, 'X')]: 120 })
    expect(h.cost).toBe(120)
    expect(h.gain).toBe(30)
    expect(h.costManual).toBe(true)
  })
  it('wpis nadpisuje koszt obligacji liczony z ceny emisyjnej (np. zamiana po 99,90 zł)', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ symbol: 'EDO0130', name: 'EDO0130', price: 110 })], null, undefined, '2026-12-16')
    expect(reportHoldings(s, engine, fx)[0].gain).toBe(100)
    const [h] = reportHoldings(s, engine, fx, undefined, '2026-12-16', { [costKey(a.key, 'EDO0130')]: 999 })
    expect(h.gain).toBeCloseTo(101)
  })
})
import { applyTxEdits } from '../src/model'
describe('poprawki wpisów i dat', () => {
  it('korekta wpisu XTB po extId nakłada się na dane z importu', () => {
    const t = { account: 'XTB|1', date: '2025-01-02T10:00:00Z', type: 'BUY', symbol: 'A', quantity: 10, price: 5, currency: 'PLN', fee: 0, amount: 0, source: 'xtb', extId: 'xtb:1:7' } as const
    const [e] = applyTxEdits([t], { 'xtb:1:7': { price: 6, date: '2025-01-03T12:00:00.000Z' } })
    expect(e.price).toBe(6); expect(e.quantity).toBe(10); expect(e.edited).toBe(true)
    expect(applyTxEdits([t], {})[0].edited).toBeUndefined()
  })
  it('data zakupu wpisana dla pozycji z raportu', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ price: 15, cost: 100 })], null, undefined, '2026-12-16')
    const [h] = reportHoldings(s, engine, fx, undefined, '2026-12-16', undefined, { [costKey(a.key, 'X')]: '2023-05-10' })
    expect(h.firstLot).toBe('2023-05-10')
  })
})
