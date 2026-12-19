import { describe, expect, it } from 'vitest'
import { addSeries, periodGain, twr, type ValuePoint } from '../src/core/history'

// Zgłoszenie: każdy rachunek osobno powyżej inflacji, a suma poniżej (dane fikcyjne).
const P = (date: string, value: number, flow = 0): ValuePoint => ({ date, value, flow })
const last = (pts: ValuePoint[]) => twr(pts).at(-1)!.value

describe('TWR: wypłata wychodzi na końcu odcinka', () => {
  it('sprzedaż z zyskiem i wypłata prawie całości: wynik odcinka to zysk, nie setki procent', () => {
    // wczoraj 10 000 zł w akcjach; dziś sprzedane za 10 400 zł, wypłacone 9 900 zł, zostaje 500 zł
    expect(last([P('2026-03-01', 10000), P('2026-03-02', 500, -9900)])).toBeCloseTo(4, 9) // dawniej +400%
  })
  it('sprzedaż ze stratą i wypłata całości: strata, nie −100%', () => {
    expect(last([P('2026-03-01', 10000), P('2026-03-02', 0, -9500)])).toBeCloseTo(-5, 9)
  })
  it('wypłata większa niż wczorajsza wycena (zysk w dniu sprzedaży) nie gubi odcinka', () => {
    expect(last([P('2026-03-01', 10000), P('2026-03-02', 100, -10300)])).toBeCloseTo(4, 9) // dawniej 0%
  })
  it('wpłata bez zmian: pracuje od początku odcinka', () => {
    expect(last([P('2026-03-01', 1000), P('2026-03-02', 2200, 1000)])).toBeCloseTo(10, 9)
  })
  it('wypłata bez zmiany cen nie tworzy wyniku; pusty rachunek po wypłacie zachowuje dotychczasowy wynik', () => {
    expect(last([P('2026-03-01', 1000), P('2026-03-02', 400, -600)])).toBeCloseTo(0, 9)
    expect(last([P('2026-03-01', 1000), P('2026-03-02', 1100), P('2026-03-03', 0, -1100), P('2026-03-04', 0)])).toBeCloseTo(10, 9)
  })
})

describe('TWR rachunków i sumy po przeniesieniu pieniędzy między rachunkami', () => {
  // A: 10 000 zł, +4%, potem prawie wszystko przeniesione do B. B: 1 000 zł, +10% gdy mały, −2% po zasileniu. Inflacja okresu: 3%.
  const A = [P('2026-03-01', 10000), P('2026-03-02', 10400), P('2026-03-03', 500, -9900), P('2026-03-04', 500)]
  const B = [P('2026-03-01', 1000), P('2026-03-02', 1100), P('2026-03-03', 11000, 9900), P('2026-03-04', 10780)]
  const all = addSeries(A, B)
  it('po poprawce każdy rachunek ma wynik zgodny z cenami: A +4%, B +7,8%', () => {
    expect(last(A)).toBeCloseTo(4, 9)
    expect(last(B)).toBeCloseTo(7.8, 9)
  })
  it('suma +2,55% jest niższa niż oba rachunki – to własność stopy ważonej czasem, zgodna z zyskiem w zł', () => {
    expect(all.map(p => p.flow)).toEqual([0, 0, 0, 0]) // przeniesienie znosi się w sumie
    expect(last(all)).toBeCloseTo((11280 / 11000 - 1) * 100, 9)
    expect([periodGain(A), periodGain(B), periodGain(all)]).toEqual([400, -120, 280]) // B ma +7,8% TWR, ale −120 zł: stracił, gdy był duży
  })
})
