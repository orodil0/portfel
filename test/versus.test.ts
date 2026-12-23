import { describe, expect, it } from 'vitest'
import { pct, pp } from '../src/fmt'
import { periodLabel, versus } from '../src/ui/labels'

describe('11: kafelek porównania i etykieta okresu', () => {
  it('portfel +1,25%, indeks +5,11% → −3,86 p.p.', () => {
    const my = 1.25, index = 5.11
    expect(versus('S&P 500')).toBe('Porównanie z S&P 500')
    expect(pp(my - index)).toBe('−3,86 p.p.')
    expect(`portfel ${pct(my)}, indeks ${pct(index)}`).toBe('portfel +1,25%, indeks +5,11%')
  })
  it('okres zawsze z rzeczywistymi datami', () => {
    expect(periodLabel('3M', '2026-09-18', '2026-12-18')).toBe('3M · 18.09–18.12.2026')
    expect(periodLabel('3M', '2025-12-18', '2026-03-18')).toBe('3M · 18.12.2025–18.03.2026')
  })
})
