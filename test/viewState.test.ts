import { describe, expect, it } from 'vitest'
import { sanitizeFilters, sanitizeView, validFrom } from '../src/core/viewState'

const allowed = { periods: ['1M', '3M'] as const, benchmarks: ['SP500', 'WIG20'] as const, currencies: ['PLN', 'EUR'], defaults: { period: '3M' as '1M' | '3M', bench: 'SP500' as 'SP500' | 'WIG20', ccy: 'PLN', mapMode: 'buy' as const } }
const def = allowed.defaults
describe('zapamiętany widok (#04)', () => {
  it('prawidłowe wartości przechodzą', () => {
    expect(sanitizeView(JSON.stringify({ v: 1, period: '1M', bench: 'WIG20', ccy: 'EUR', mapMode: 'period' }), allowed)).toEqual({ period: '1M', bench: 'WIG20', ccy: 'EUR', mapMode: 'period' })
  })
  it('nieprawidłowe wracają do domyślnych i nie rzucają', () => {
    for (const raw of [null, '', '{', '5', 'null', JSON.stringify({ period: '1M' }), JSON.stringify({ v: 2, period: '1M' }), JSON.stringify({ v: 1, period: '9L', bench: 'X', ccy: 'ZZZ', mapMode: 'y' })])
      expect(sanitizeView(raw, allowed), String(raw)).toEqual(def)
  })
  it('data z przyszłości albo zły zapis – brak własnego początku', () => {
    expect(validFrom('2026-01-05', '2026-12-23')).toBe('2026-01-05')
    for (const x of ['2027-01-01', '2026-13-45', 'wczoraj', 3, null]) expect(validFrom(x, '2026-12-23')).toBeNull()
  })
  it('filtry: tylko znane pola o zgodnym typie', () => {
    expect(sanitizeFilters('{"q":"a","oldest":"tak","x":1}', { q: '', oldest: false })).toEqual({ q: 'a', oldest: false })
  })
})
