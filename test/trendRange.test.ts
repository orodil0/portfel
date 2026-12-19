/** Audyt #93 (po #150): początek okresu „Max” – gotówka i raporty niezależnie od notowań. */
import { describe, expect, it } from 'vitest'
import { trendRange } from '../src/core/trendRange'
import { sampleDates, withFlowDays } from '../src/core/history'

const today = '2026-12-19'
describe('#93: zakres wykresu bez notowań', () => {
  it('próba audytora: A sama wpłata z 1.06.2026, B wycena z 1.02.2025 – A od wpłaty, B od wyceny, A+B od 1.02.2025', () => {
    expect(trendRange({ today, firstTx: '2026-06-01', priced: false }).earliest).toBe('2026-06-01')
    expect(trendRange({ today, priced: false, firstRep: '2025-02-01' }).earliest).toBe('2025-02-01')
    expect(trendRange({ today, firstTx: '2026-06-01', priced: false, firstRep: '2025-02-01' }).earliest).toBe('2025-02-01')
    // notowania innych papierów (np. benchmark w tej samej paczce) niczego tu nie ograniczają
    expect(trendRange({ today, firstTx: '2026-06-01', priced: false, firstRep: '2025-02-01', coverage: '2026-11-01' }).earliest).toBe('2025-02-01')
  })
  it('bez zmian dla papierów: zasięg notowań ogranicza operacje i – gdy operacje są starsze niż notowania – także raporty', () => {
    expect(trendRange({ today, firstTx: '2024-01-10', priced: true, coverage: '2025-03-01' }).earliest).toBe('2025-03-01')
    expect(trendRange({ today, firstTx: '2024-01-10', priced: true, coverage: '2023-01-01' }).earliest).toBe('2024-01-10')
    expect(trendRange({ today, firstTx: '2024-01-10', priced: true, coverage: '2025-03-01', firstRep: '2023-05-01' }).earliest).toBe('2025-03-01')
    expect(trendRange({ today, firstTx: '2025-06-10', priced: true, coverage: '2025-03-01', firstRep: '2023-05-01' }).earliest).toBe('2023-05-01')
    expect(trendRange({ today, firstTx: '2024-01-10', priced: true }).earliest).toBe(today) // papiery bez żadnych notowań: jak dotąd
    expect(trendRange({ today, priced: false, firstRep: '2025-02-01', firstBond: '2024-07-01' }).earliest).toBe('2024-07-01')
  })
  it('dni wycen z raportów zostają w próbkach także przy kroku co 7 dni', () => {
    const dates = withFlowDays(sampleDates('2023-01-01', today, 7), ['2025-02-01', '2026-12-10'])
    expect(dates).toContain('2025-02-01'); expect(dates).toContain('2026-12-10')
  })
})
