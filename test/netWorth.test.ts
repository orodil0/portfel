import { describe, expect, it } from 'vitest'
import { netWorth } from '../src/core/netWorth'

describe('M4: majątek netto', () => {
  const savings = { available: 25000, locked: 40000, total: 65000 }
  it('inwestycje + oszczędności + nieruchomości − zobowiązania; dostępne = wolne środki + oszczędności bez lokat', () => {
    const n = netWorth({ investments: 100000, cash: 5000, savings, properties: 500000, loans: 300000 })
    expect(n.total).toBe(365000)
    expect(n.parts.map(p => [p.id, p.value])).toEqual([['investments', 100000], ['savings', 65000], ['properties', 500000], ['loans', -300000]])
    expect([n.available, n.locked]).toEqual([30000, 40000])
  })
  it('zerowe składniki pomijane, majątek może być ujemny', () => {
    const n = netWorth({ investments: 0, cash: 0, savings: { available: 0, locked: 0, total: 0 }, properties: 0, loans: 1200 })
    expect(n.total).toBe(-1200)
    expect(n.parts).toEqual([{ id: 'loans', value: -1200 }])
  })
})
