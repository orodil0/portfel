import { describe, expect, it } from 'vitest'
import { topPositions } from '../src/core/topPositions'

const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `W${String(i).padStart(3, '0')}`, value: 100.333 + i * 7.777 }))

describe('18: największe pozycje', () => {
  it('pięć największych malejąco, reszta razem, suma co do grosza', () => {
    const t = topPositions(many(120))
    expect(t.top.map(x => x.name)).toEqual(['W119', 'W118', 'W117', 'W116', 'W115'])
    expect(t.rest!.count).toBe(115)
    expect(t.top.reduce((s, x) => s + x.cents, 0) + t.rest!.cents).toBe(t.totalCents)
    expect(Number.isInteger(t.totalCents)).toBe(true)
  })
  it('do pięciu pozycji – bez wiersza „Pozostałe”', () => {
    for (const n of [0, 1, 5]) { const t = topPositions(many(n)); expect(t.top).toHaveLength(n); expect(t.rest).toBeNull() }
    expect(topPositions(many(6)).rest).toEqual({ count: 1, cents: 10033 })
  })
  it('pozycja bez ceny nie wchodzi do listy ani sumy i jest policzona osobno', () => {
    const t = topPositions([{ name: 'A', value: 10 }, { name: 'B', value: null }, { name: 'C', value: 30 }])
    expect(t.top.map(x => x.name)).toEqual(['C', 'A'])
    expect(t.totalCents).toBe(4000)
    expect(t.unpriced).toBe(1)
  })
  it('równe wartości: kolejność według nazwy, więc lista się nie przestawia między przeliczeniami', () => {
    expect(topPositions([{ name: 'Żabka', value: 5 }, { name: 'Alfa', value: 5 }, { name: 'Beta', value: 5 }]).top.map(x => x.name)).toEqual(['Alfa', 'Beta', 'Żabka'])
  })
})
