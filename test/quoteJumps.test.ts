import { describe, expect, it } from 'vitest'
import { orphanSplits, priceJumps, quoteJumps, splitTx, splitViews } from '../src/core/splits'

const pts = (...v: number[]) => v.map((value, i) => ({ date: `2026-03-${String(i + 2).padStart(2, '0')}`, value }))

describe('nagłe skoki kursu', () => {
  it('wyskok z powrotem to jeden skok i nie podpowiada podziału', () => {
    const p = pts(300, 301, 75, 302)
    expect(quoteJumps(p)).toEqual([{ date: '2026-03-04', value: 75, prevDate: '2026-03-03', prev: 301, returned: true }])
    expect(priceJumps(p)).toEqual([])
  })
  it('trwała zmiana poziomu: skok i podpowiedź podziału', () => {
    const p = pts(300, 301, 75, 76)
    expect(quoteJumps(p).map(j => j.returned)).toEqual([false])
    expect(priceJumps(p)).toEqual([{ date: '2026-03-04', ratio: 4 }])
  })
  it('ruch poniżej dwukrotności nie jest skokiem', () => expect(quoteJumps(pts(46.8, 70.39, 50.97))).toEqual([]))
  it('podział dodany z ostrzeżenia bez skoku w notowaniach jest wskazywany', () => {
    const t = { ...splitTx({ account: 'A', symbol: 'X', currency: 'PLN', held: 1, date: '2026-03-04', ratio: 4 }), id: 1 }
    const views = (v: number[]) => new Map([['X', splitViews(pts(...v), undefined, [{ date: '2026-03-04', ratio: 4 }])]])
    expect(orphanSplits([t], views([300, 301, 302, 303]), () => true)).toEqual([t])
    expect(orphanSplits([t], views([300, 301, 75, 76]), () => true)).toEqual([])
    expect(orphanSplits([{ ...t, note: 'wpisany ręcznie' }], views([300, 301, 302]), () => true)).toEqual([])
  })
})
