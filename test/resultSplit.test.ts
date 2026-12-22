import { describe, expect, it } from 'vitest'
import { splitItems } from '../src/core/resultSplit'

// #162: układ „Skąd ten wynik” – plusy po lewej, minusy po prawej, sumy pod kolumnami. Dane fikcyjne.
describe('rozbicie wyniku na zwiększające i zmniejszające', () => {
  it('próba z audytu: kapitał 1000 − 200 = 800, wynik 30 − (50 + 5) = −25, wartość 775', () => {
    const k = splitItems([{ label: 'Wpłaty', v: 1000 }, { label: 'Wypłaty', v: -200 }], 800)
    expect(k.plus.map(i => i.v)).toEqual([1000]); expect(k.minus.map(i => i.v)).toEqual([200]); expect(k.net).toBe(800)
    const w = splitItems([{ label: 'Dywidendy', v: 30 }, { label: 'Zmiana wyceny', v: -50 }, { label: 'Opłaty', v: -5 }], -25)
    expect(w.plusSum).toBe(30); expect(w.minusSum).toBe(55); expect(w.net).toBe(-25)
    expect(k.net + w.net).toBe(775)
  })
  it('zero: brak pozycji, suma 0; pozycje zerowe są pomijane', () => {
    const s = splitItems([{ label: 'A', v: 0 }, { label: 'B', v: 0.001 }], 0)
    expect(s.plus).toEqual([]); expect(s.minus).toEqual([]); expect(s.net).toBe(0)
  })
  it('strata: wszystko po stronie minusów, suma ujemna', () => {
    const s = splitItems([{ label: 'Wycena', v: -120.5 }, { label: 'Opłaty', v: -4.5 }], -125)
    expect(s.plus).toEqual([]); expect(s.minusSum).toBe(125); expect(s.net).toBe(-125)
  })
  it('zwrot opłaty (dodatnia opłata) trafia do plusów, zwykła opłata do minusów', () => {
    const s = splitItems([{ label: 'Opłaty', v: 3 }, { label: 'Prowizja', v: -5 }], -2)
    expect(s.plus[0]).toMatchObject({ label: 'Opłaty', v: 3 }); expect(s.minus[0]).toMatchObject({ label: 'Prowizja', v: 5 }); expect(s.net).toBe(-2)
  })
  it('zaokrąglenia: dwa składniki po 0,014 przy sumie 0,03 – pozycja „Zaokrąglenia”, sumy zgodne co do grosza', () => {
    const s = splitItems([{ label: 'A', v: 0.014 }, { label: 'B', v: 0.014 }], 0.028)
    expect(s.plus.map(i => i.v)).toEqual([0.01, 0.01, 0.01]); expect(s.plus.at(-1)!.label).toBe('Zaokrąglenia'); expect(s.net).toBe(0.03)
  })
  it('kolumny sumują się do sumy końcowej także przy mieszanych znakach i groszach', () => {
    const s = splitItems([{ label: 'A', v: 10.005 }, { label: 'B', v: -3.335 }, { label: 'C', v: -3.335 }, { label: 'D', v: 0.004 }], 3.339)
    expect(s.net).toBe(3.34); expect(s.plusSum - s.minusSum).toBeCloseTo(3.34, 9)
  })
})
