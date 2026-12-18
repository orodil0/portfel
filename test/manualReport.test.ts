import { describe, expect, it } from 'vitest'
import { buildManualReport, foreignPrevious, rowsFrom, snapshotPrices, type ManualRow } from '../src/core/manualReport'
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
    expect(s.positions.map(p => [p.symbol, p.quantity, p.value])).toEqual([['X', 10, 500], [expect.stringMatching(/^@/), 1, 20000]])
    expect(s.positions[1].name).toBe('Lokata 6M')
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
    expect(() => buildManualReport(a, '2026-12-01', [row({ quantity: 0 })], null, undefined, '2026-12-16')).toThrow(/Wiersz 1: liczba jednostek/)
  })

  it('ten sam walor w kilku partiach (np. obligacje kupione dwukrotnie) – przyjęty i sumowany', () => {
    const lots = [row({ symbol: 'TOS0728', name: 'TOS0728', quantity: 50, price: 104, cost: 5000 }), row({}), row({ symbol: 'TOS0728', name: 'TOS0728', quantity: 82, price: 102, cost: 8200 })]
    const s = buildManualReport(a, '2026-12-01', lots, null, undefined, '2026-12-16')
    expect(s.positions.filter(p => p.symbol === 'TOS0728').map(p => p.quantity)).toEqual([50, 82])
    expect(rowsFrom(s).filter(r => r.symbol === 'TOS0728').map(r => [r.quantity, r.price, r.cost])).toEqual([[50, 104, 5000], [82, 102, 8200]])
    const h = reportHoldings(s, engine, fx).find(x => x.symbol === 'TOS0728')!
    expect([h.quantity, h.value, h.cost]).toEqual([132, 50 * 104 + 82 * 102, 13200])
    expect(h.gain).toBeCloseTo(364)
    const price = snapshotPrices(s).find(p => p.symbol === 'TOS0728')!
    expect(price.price).toBeCloseTo((50 * 104 + 82 * 102) / 132)
    const c = openingChanges(s, [], true)
    expect(c.add.filter(t => t.symbol === 'TOS0728').map(t => [t.quantity, t.price])).toEqual([[132, 100]])
  })

  it('partie: aktywo wyceniane kwotą tylko raz, jedna waluta na walor, partia bez ceny nie trafia do tabeli cen', () => {
    const amount = row({ kind: 'amount', symbol: '', name: 'Lokata', price: 1000 })
    // #106 B: dwa nowe aktywa kwotowe o tej samej nazwie to dwa osobne aktywa (różne identyfikatory); ten sam identyfikator dwa razy – błąd
    const two = buildManualReport(a, '2026-12-01', [amount, amount], null, undefined, '2026-12-16')
    expect(new Set(two.positions.map(p => p.symbol)).size).toBe(2)
    const same = { ...amount, symbol: two.positions[0].symbol }
    expect(() => buildManualReport(a, '2026-12-01', [same, same], null, undefined, '2026-12-16')).toThrow(/Wiersz 2: .* występuje dwa razy/)
    expect(() => buildManualReport(a, '2026-12-01', [row({}), row({ currency: 'EUR' })], null, undefined, '2026-12-16')).toThrow(/Wiersz 2: X ma inną walutę niż w wierszu 1/)
    const s = buildManualReport(a, '2026-12-01', [row({}), row({ price: null })], null, undefined, '2026-12-16')
    expect(snapshotPrices(s)).toEqual([])
    expect(reportHoldings(s, engine, fx)[0].value).toBeNull()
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
