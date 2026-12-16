import { describe, expect, it } from 'vitest'
import { annualized, bondInfo } from '../src/core/bonds'
import { annualOf } from '../src/core/view'
import type { Holding } from '../src/core/tax'

describe('obligacje skarbowe detaliczne', () => {
  it('seria → typ, wykup i szacowany zakup', () => {
    expect(bondInfo('EDO0732')).toEqual({ type: 'EDO', maturity: '2032-07', bought: '2022-07-01' })
    expect(bondInfo('TOS0728')).toEqual({ type: 'TOS', maturity: '2028-07', bought: '2025-07-01' })
    expect(bondInfo('COI0129')?.bought).toBe('2025-01-01')
    expect(bondInfo('OTS0127')?.bought).toBe('2026-10-01')
    expect(bondInfo('CDR.PL')).toBeNull()
  })
  it('średni wynik roczny (składany)', () => {
    expect(annualized(121, 100, '2024-01-01', '2026-01-01')).toBeCloseTo(10, 0)
    expect(annualized(110, 100, '2026-12-10', '2026-12-16')).toBeNull() // za krótko
  })
  it('grupa: wyniki roczne ważone kosztem', () => {
    const h = (cost: number, value: number, firstLot: string) => ({ cost, value, gain: value - cost, firstLot } as Holding)
    const r = annualOf([h(1000, 1100, '2025-12-16'), h(3000, 3000, '2025-12-16')], '2026-12-16')!
    expect(r).toBeCloseTo(2.5, 1)
    expect(annualOf([h(100, 110, '2025-12-16'), { ...h(100, 0, '2025-12-16'), value: null, gain: null }], '2026-12-16')).toBeNull()
  })
})
