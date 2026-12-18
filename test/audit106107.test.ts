import { describe, expect, it } from 'vitest'
import { checkEdits } from '../src/core/backup'
import { amountPriceSuspects } from '../src/core/identity'
import { splitCashFields } from '../src/core/validate'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { costKey } from '../src/core/reports'
import { AMOUNT_ASSET, reportHoldings } from '../src/core/reports'

// Dane fikcyjne. Luki z przeglądu 3/4 audytora w #106 i #107.
describe('#106: możliwe źródło podejrzanej ceny wymaga tej samej waluty', () => {
  const snap = (valueCurrency: string) => [{ account: 'R|1', broker: 'R', number: '1', asOf: '2026-05-01T12:00:00.000Z',
    positions: [{ symbol: 'ABC', quantity: 1, value: 5000, valueCurrency, cost: null, category: AMOUNT_ASSET }] }] as any
  const price = (currency: string) => [{ symbol: 'ABC', price: 5000, currency, asOf: '2026-05-01T12:00:00.000Z', source: 'ręcznie' }]
  const holders = [{ account: 'X|2', symbol: 'ABC' }]
  it('5 000 PLN przy aktywie i 5 000 EUR w tabeli cen to nie jest dopasowanie', () => {
    expect(amountPriceSuspects(price('EUR'), snap('PLN'), holders)).toEqual([])
  })
  it('ta sama kwota, waluta i dzień nadal wskazują możliwe źródło', () => {
    expect(amountPriceSuspects(price('PLN'), snap('PLN'), holders)).toHaveLength(1)
  })
})

describe('#106: aktywo kwotowe bez kwoty nie bierze wspólnej ceny symbolu', () => {
  const fx = new FX({}, {})
  const account = { key: 'B|1', broker: 'B', number: '1', label: 'B', wrapper: 'Zwykły', manual: true, currency: 'PLN' } as any
  const engine = new TaxEngine([], new Map([['B|1', account]]), fx, new Map(), [])
  const snap = (category?: string) => ({ account: 'B|1', broker: 'B', number: '1', asOf: '2026-05-01T12:00:00.000Z',
    positions: [{ symbol: 'ABC', quantity: 1, value: 0, valueCurrency: 'PLN', cost: null, noPrice: true, category }] }) as any
  const shared = new Map([['ABC', { symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-05-02', source: 'ręcznie' }]])
  it('pusta kwota zostaje „brak wyceny”, a nie 100 zł ze wspólnej tabeli', () => {
    const h = reportHoldings(snap(AMOUNT_ASSET), engine, fx, shared, '2026-05-03')[0]
    expect(h.value).toBeNull(); expect(h.price).toBeNull()
  })
  it('papier w sztukach bez ceny nadal bierze wspólną cenę; aktywo kwotowe bierze cenę przypisaną do własnego rachunku', () => {
    expect(reportHoldings(snap('Akcje'), engine, fx, shared, '2026-05-03')[0].value).toBe(100)
    const own = new Map([...shared, [costKey('B|1', 'ABC'), { symbol: 'ABC', price: 5200, currency: 'PLN', asOf: '2026-05-02', source: 'ręcznie' }]])
    expect(reportHoldings(snap(AMOUNT_ASSET), engine, fx, own, '2026-05-03')[0].value).toBe(5200)
  })
})

describe('#107: stary podział z kwotą', () => {
  const split = { account: 'A', date: '2026-03-01T10:00:00.000Z', type: 'SPLIT', symbol: 'ABC', quantity: 2, price: 0, fee: 0, amount: 500, currency: 'PLN', source: 'csv', extId: 'abc' }
  it('lista pól do wyzerowania: nazwa pola i wartość', () => {
    expect(splitCashFields({ ...split, fee: 3 })).toEqual([{ field: 'amount', label: 'kwota', value: 500 }, { field: 'fee', label: 'prowizja', value: 3 }])
    expect(splitCashFields({ ...split, amount: 0 })).toEqual([])
    expect(splitCashFields({ ...split, type: 'BUY' })).toEqual([])
  })
  it('kopia: korekta samej notatki nie odrzuca kopii z odziedziczoną sprzecznością', () => {
    expect(checkEdits({ abc: { note: 'ok' } }, [split])).toEqual([])
    expect(checkEdits({ abc: { amount: 0 } }, [split])).toEqual([])
    expect(checkEdits({ abc: { date: '2026-03-02T10:00:00.000Z' } }, [split])).toEqual([])
  })
  it('kopia: korekta, która wpisuje podziałowi nową kwotę, cenę albo prowizję, jest odrzucana', () => {
    expect(checkEdits({ abc: { amount: 700 } }, [split])[0]).toContain('podział nie może mieć kwoty')
    expect(checkEdits({ abc: { fee: 5 } }, [split])[0]).toContain('podział nie może mieć kwoty')
    expect(checkEdits({ abc: { amount: 500 } }, [{ ...split, amount: 0 }])[0]).toContain('podział nie może mieć kwoty')
  })
  it('kopia: pozostałe pola korekty są nadal kontrolowane', () => {
    expect(checkEdits({ abc: { quantity: 0 } }, [split]).length).toBeGreaterThan(0)
    expect(checkEdits({ abc: { foo: 1 } }, [split])[0]).toContain('niedozwolone pole')
  })
})
