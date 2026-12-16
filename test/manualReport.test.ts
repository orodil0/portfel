import { describe, expect, it } from 'vitest'
import { buildManualReport, foreignPrevious, rowsFrom, type ManualRow } from '../src/core/manualReport'
import { reportHoldings } from '../src/core/reports'
import { openingChanges } from '../src/core/opening'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account } from '../src/core/types'

const a: Account = { key: 'Bossa|1', broker: 'Bossa', number: '1', label: 'Bossa', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const row = (p: Partial<ManualRow>): ManualRow => ({ kind: 'units', symbol: 'X', name: 'X', quantity: 10, price: 50, currency: 'PLN', cost: null, ...p })
const fx = new FX({}, { EUR: 4.3 })
const engine = new TaxEngine([], new Map([[a.key, a]]), fx, new Map(), [])

describe('ręczny stan rachunku (plan B2)', () => {
  it('papier wg jednostek, aktywo wg kwoty, gotówka', () => {
    const s = buildManualReport(a, '2026-12-01', [row({}), row({ kind: 'amount', symbol: '', name: 'Lokata 6M', price: 20000 })], 1500, undefined, '2026-12-16')
    expect(s.positions.map(p => [p.symbol, p.quantity, p.value])).toEqual([['X', 10, 500], ['LOKATA-6M', 1, 20000]])
    expect(s.cash).toBe(1500)
    expect(s.manual).toBe(true)
    expect(rowsFrom(s)[1]).toMatchObject({ kind: 'amount', price: 20000 })
  })

  it('brak ceny = wartość nieznana (nie zero)', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ price: null })], null, undefined, '2026-12-16')
    const [h] = reportHoldings(s, engine, fx)
    expect(h.value).toBeNull()
    expect(s.cash).toBeUndefined()
  })

  it('własna waluta: wartość przeliczana na zł kursem z dnia stanu', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ currency: 'EUR', price: 10, quantity: 2 })], null, undefined, '2026-12-16')
    expect(reportHoldings(s, engine, fx)[0].value).toBeCloseTo(86)
  })

  it('poprzedni stan zachowany do przywrócenia (jeden poziom)', () => {
    const s1 = buildManualReport(a, '2026-11-01', [row({ price: 40 })], null, undefined, '2026-12-16')
    const s2 = buildManualReport(a, '2026-12-01', [row({})], null, s1, '2026-12-16')
    const s3 = buildManualReport(a, '2026-12-10', [row({ price: 60 })], null, s2, '2026-12-16')
    expect(s3.previous?.asOf).toBe(s2.asOf)
    expect(s3.previous?.previous).toBeUndefined()
  })

  it('błędy z numerem wiersza; data z przyszłości odrzucona', () => {
    expect(() => buildManualReport(a, '2026-12-20', [], null, undefined, '2026-12-16')).toThrow(/przyszłości/)
    expect(() => buildManualReport(a, '2026-12-01', [row({}), row({})], null, undefined, '2026-12-16')).toThrow(/Wiersz 2: X występuje dwa razy/)
    expect(() => buildManualReport(a, '2026-12-01', [row({ quantity: 0 })], null, undefined, '2026-12-16')).toThrow(/Wiersz 1: liczba jednostek/)
  })

  it('późniejsze operacje liczą się od tego stanu (bilans otwarcia)', () => {
    const s = buildManualReport(a, '2026-12-01', [row({ cost: 450 })], 100, undefined, '2026-12-16')
    const c = openingChanges(s, [], true)
    expect(c.add.map(t => [t.type, t.quantity || t.amount, t.price])).toEqual([['BUY', 10, 45], ['DEPOSIT', 100, 0]])
  })

  it('#49: nie przyjmuje poprzedniego stanu z innego rachunku', () => {
    const other = buildManualReport({ ...a, key: 'INNY|1' }, '2026-12-01', [row({})], 8000, undefined, '2026-12-16')
    expect(() => buildManualReport(a, '2026-12-02', [row({})], 200, other, '2026-12-16')).toThrow(/innego rachunku/)
    const own = buildManualReport(a, '2026-12-01', [row({})], 200, undefined, '2026-12-16')
    const next = buildManualReport(a, '2026-12-02', [row({})], 250, own, '2026-12-16')
    expect(next.previous!.account).toBe(a.key); expect(next.previous!.cash).toBe(200)
    expect(foreignPrevious(next)).toBe(false)
    expect(foreignPrevious({ ...next, previous: other })).toBe(true)
  })
})
