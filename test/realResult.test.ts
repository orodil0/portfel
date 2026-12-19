import { describe, expect, it } from 'vitest'
import { realResult, twr, type ValuePoint } from '../src/core/history'

// Zgłoszenie: Max pokazuje stopę portfela wobec inflacji od 2020, choć prawie cały kapitał wszedł w 2024 (dane fikcyjne).
// Poziom cen: 100 na początku 2020, 140 na początku 2024, 147 na koniec 2025 (40% inflacji w latach małego kapitału, potem 5%).
const LEVEL: Record<string, number> = { '2020-01-01': 100, '2024-01-01': 140, '2025-12-31': 147 }
const level = (d: string) => LEVEL[d]
const P = (date: string, value: number, flow = 0): ValuePoint => ({ date, value, flow })

describe('porównanie z inflacją ważone pieniądzem (wpłaty urealnione)', () => {
  // 1 000 zł od 2020 bez zmiany wartości; w 2024 wpłata 99 000 zł; do końca 2025 portfel rośnie o 20% do 120 000 zł
  const pts = [P('2020-01-01', 1000), P('2024-01-01', 100000, 99000), P('2025-12-31', 120000)]

  it('stopa ważona czasem przegrywa z inflacją od 2020: +20% wobec +47%', () => {
    expect(twr(pts).at(-1)!.value).toBeCloseTo(20, 9)
    expect((level('2025-12-31') / level('2020-01-01') - 1) * 100).toBeCloseTo(47, 9)
  })

  it('wpłaty urealnione: każda złotówka indeksowana od swojej daty – portfel jest wyraźnie ponad inflacją', () => {
    const r = realResult(pts, level)!
    // 1 000 zł × 147/100 + 99 000 zł × 147/140 = 1 470 + 103 950
    expect(r.indexed).toBeCloseTo(105420, 6)
    expect(r.excess).toBeCloseTo(120000 - 105420, 6)
    expect(r.pct).toBeCloseTo((120000 / 105420 - 1) * 100, 9) // +13,83%
    expect(r.line.map(p => +p.value.toFixed(2))).toEqual([0, -0.4, 13.83]) // w 2024: 100 000 wobec 1 400 + 99 000
  })

  it('bez inflacji wynik to zwykły zysk do wpłat; przy wyniku równym inflacji wychodzi zero', () => {
    expect(realResult(pts, () => 1)!.pct).toBeCloseTo(20, 9)
    const same = realResult([P('2020-01-01', 1000), P('2024-01-01', 1400), P('2025-12-31', 1470)], level)!
    expect(same.excess).toBeCloseTo(0, 9); expect(same.pct).toBeCloseTo(0, 9)
  })

  it('wypłata zmniejsza wpłaty urealnione od swojej daty; pojedyncze przepływy mają własne daty', () => {
    const r = realResult([P('2020-01-01', 1000), { date: '2025-12-31', value: 900, flow: -500, flows: [{ date: '2024-01-01', amount: -500 }] }], level)!
    expect(r.indexed).toBeCloseTo(1470 - 525, 9) // 1 000 × 1,47 − 500 × 147/140
    expect(r.excess).toBeCloseTo(900 - 945, 9)
  })

  it('wypłacono więcej, niż wniesiono: kwota jest, procentu nie ma; za mało punktów – brak wyniku', () => {
    const r = realResult([P('2020-01-01', 1000), P('2024-01-01', 100, -2000)], () => 1)!
    expect([r.indexed, r.excess, r.pct]).toEqual([-1000, 1100, null])
    expect(realResult([P('2020-01-01', 1000)], level)).toBeNull()
  })
})

describe('ta sama metoda dla indeksu: te same wpłaty w indeksie', () => {
  it('indeks +10% od wpłaty: wartość porównana z wpłatami rosnącymi z indeksem', () => {
    const idx: Record<string, number> = { '2025-01-02': 5000, '2025-06-02': 5500, '2025-12-30': 6050 }
    const r = realResult([P('2025-01-02', 1000), P('2025-06-02', 3200, 2000), P('2025-12-30', 3400)], d => idx[d])!
    expect(r.indexed).toBeCloseTo(1000 * 1.21 + 2000 * 1.1, 9)
    expect(r.excess).toBeCloseTo(3400 - 3410, 9)
  })
  it('brak notowania indeksu w dniu wpłaty albo na końcu: brak wyniku zamiast po cichu pominiętej wpłaty', () => {
    const idx: Record<string, number> = { '2025-01-02': 5000, '2025-12-30': 6050 }
    expect(realResult([P('2025-01-02', 1000), P('2025-06-02', 3200, 2000), P('2025-12-30', 3400)], d => idx[d] ?? NaN)).toBeNull()
    expect(realResult([P('2025-01-02', 1000), P('2025-12-31', 1100)], d => idx[d] ?? NaN)).toBeNull()
  })
})
