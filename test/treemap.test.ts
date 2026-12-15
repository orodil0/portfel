import { describe, it, expect } from 'vitest'
import { squarify } from '../src/ui/treemap'
describe('mapa kafelków', () => {
  it('pola proporcjonalne do wartości i wypełniają całość', () => {
    const r = squarify([6, 6, 4, 3, 2, 2, 1], 600, 400)
    const area = r.map(x => x.w * x.h)
    expect(area.reduce((a, b) => a + b, 0)).toBeCloseTo(240000)
    expect(area[0] / area[6]).toBeCloseTo(6)
    for (const x of r) { expect(x.x + x.w).toBeLessThanOrEqual(600.001); expect(x.y + x.h).toBeLessThanOrEqual(400.001) }
  })
})
