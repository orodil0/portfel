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
  it('pole wskazane jako ostatnie (kafelek „Pozostałe”) leży w prawym dolnym rogu, także gdy jest największe albo średnie; pola zachowują powierzchnię', () => {
    for (const values of [[6, 6, 4, 3, 2, 2, 1], [1, 9, 3, 2], [5, 4, 3, 2, 8], [2, 7]]) for (const last of values.map((_, i) => i)) {
      const r = squarify(values, 600, 400, last), q = r[last], total = values.reduce((s, v) => s + v, 0)
      expect(q.x + q.w).toBeCloseTo(600, 6)
      expect(q.y + q.h).toBeCloseTo(400, 6)
      values.forEach((v, i) => expect(r[i].w * r[i].h).toBeCloseTo((v / total) * 240000, 4))
    }
  })
})
