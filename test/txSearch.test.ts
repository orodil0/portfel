import { describe, expect, it } from 'vitest'
import { buildIndex, NO_FILTERS, search, type Filters } from '../src/core/txSearch'
import type { Tx } from '../src/core/types'

const base = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'a' }
// 10 121 operacji: co setna to wpłata 1000 w 2019, reszta opłaty −1 w 2026; jeden wpis z polskimi znakami
const tx: Tx[] = Array.from({ length: 10_121 }, (_, i) => i % 100 === 0
  ? { ...base, id: i + 1, type: 'DEPOSIT', date: '2019-03-14T10:00:00.000Z', amount: 1000 }
  : { ...base, id: i + 1, type: 'FEE', date: '2026-05-05T10:00:00.000Z', amount: -1, note: i === 1 ? 'zażółć gęślą' : undefined })
const index = buildIndex(tx, t => ({ accountLabel: 'Emerytura', wrapper: 'IKE', cls: t.symbol ? 'ETF' : 'Gotówka' }))
const n = (f: Partial<Filters>) => search(index, { ...NO_FILTERS, ...f }).length

describe('wyszukiwanie historii (#02)', () => {
  it('słowa łączone AND, bez polskich znaków, daty w trzech zapisach, kwoty z minusem i spacjami', () => {
    const dep = 102
    for (const q of ['Wpłata', 'wplata', '1000', '1 000,00', '1000.00', '2019', '14.03.2019', '2019-03-14', 'wpłata 2019 emerytura']) expect(n({ q }), q).toBe(dep)
    expect(n({ q: 'zazolc' })).toBe(1)
    expect(n({ q: '-1000' })).toBe(0)
    expect(n({ q: '−1,00' })).toBe(10_121 - dep)
    expect(n({ q: 'wpłata opłata' })).toBe(0)
  })
  it('filtry łączą się iloczynem; odwrócony zakres dat działa; kwota bez znaku', () => {
    expect(n({ type: 'DEPOSIT', wrapper: 'IKE', source: 'manual' })).toBe(102)
    expect(n({ from: '2019-12-31', to: '2019-01-01' })).toBe(102)
    expect(n({ min: '2', max: '' })).toBe(102)
    expect(n({ max: '1' })).toBe(10_121 - 102)
    expect(n({ cls: 'ETF' })).toBe(0)
    expect(n({ wrapper: 'OKI' })).toBe(0)
  })
  it('kolejność: data malejąco, przy równej nowszy wpis; rosnąco na życzenie', () => {
    expect(search(index, NO_FILTERS)[0].id).toBe(10_121)
    expect(search(index, { ...NO_FILTERS, oldest: true })[0].date.slice(0, 4)).toBe('2019')
  })
  it('10 121 operacji przeszukane szybko', () => {
    const t0 = performance.now(); search(index, { ...NO_FILTERS, q: 'emerytura 2026' })
    expect(performance.now() - t0).toBeLessThan(150)
  })
})
