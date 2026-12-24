import { describe, expect, it } from 'vitest'
import { historyStart, monthPoints, netWorth, netWorthAt } from '../src/core/netWorth'
import type { WealthItem } from '../src/core/wealth'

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

describe('M4: historia majątku netto', () => {
  const items: WealthItem[] = [
    { id: 'a', kind: 'saving', type: 'konto osobiste', name: 'A', currency: 'PLN', balances: [{ date: '2026-03-10', amount: 100 }, { date: '2026-02-01', amount: 40 }] },
    { id: 'p', kind: 'property', name: 'M', city: 'inne', area: 40, price: 1000, bought: '2026-05-05', costs: 0, share: 100, valuations: [], rent: [], rentTax: 'ryczałt' },
  ] as unknown as WealthItem[]
  it('porównanie nie zaczyna się przed pierwszym saldem konta ani przed wyceną rachunku z raportu', () => {
    expect(historyStart(items, '2025-12-31')).toBe('2026-02-01')
    expect(historyStart(items, '2025-12-31', '2026-04-01')).toBe('2026-04-01')
    expect(historyStart([], '2025-12-31')).toBe('2025-12-31')
  })
  it('punkty: początek, końce miesięcy, dziś', () => {
    expect(monthPoints('2025-12-31', '2026-03-15')).toEqual(['2025-12-31', '2026-01-31', '2026-02-28', '2026-03-15'])
    expect(monthPoints('2026-03-15', '2026-03-15')).toEqual(['2026-03-15'])
  })
  it('nieruchomość liczy się od dnia zakupu; bez kursu waluty nie ma kwoty', () => {
    expect(netWorthAt(items, 500, '2026-04-30', null, () => null)).toBe(600)
    expect(netWorthAt(items, 500, '2026-05-31', null, () => null)).toBe(1600)
    const eur = [{ ...items[0], currency: 'EUR' }] as WealthItem[]
    expect(netWorthAt(eur, 0, '2026-04-30', null, () => null)).toBeNull()
  })
})
