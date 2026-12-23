/** A15 (korzyść z IKE/OKI od zysków niezrealizowanych), A16 (procent przy koszcie 0, powód braku XIRR), A17 (stawka i symulacja OKI). Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { OKI, okiRate, savings, simulate } from '../src/core/wrappers'
import { xirr, xirrResult } from '../src/core/performance'
import { SETTINGS } from '../src/core/backup'
import { pct } from '../src/fmt'
import type { Account, Tx } from '../src/core/types'

const fx = new FX({}, {})
const empty = new TaxEngine([], new Map(), fx, new Map(), [])
const h = (wrapper: string, gain: number | null) => ({ wrapper, value: gain === null ? null : 1000 + gain, gain })
const unrealized = (holdings: ReturnType<typeof h>[]) => savings(empty, empty, 0.12, holdings)

describe('A15: symulacja podatku od niezrealizowanych zysków IKE i OKI', () => {
  it('IKE: pozycja +1000 zł i pozycja −400 zł daje 114,00 zł (zysk netto 600 zł), nie 190,00 zł', () => {
    expect(unrealized([h('IKE', 1000), h('IKE', -400)]).unrealized).toBeCloseTo(114, 10)
  })
  it('IKE −500 zł i OKI +300 zł daje 57,00 zł: strata na IKE nie obniża podatku od OKI', () => {
    expect(unrealized([h('IKE', -500), h('OKI', 300)]).unrealized).toBeCloseTo(57, 10)
  })
  it('pozycje bez wyceny są pomijane i liczone osobno; IKZE i zwykły rachunek nie wchodzą', () => {
    const s = unrealized([h('IKE', 1000), h('IKE', null), h('OKI', null), h('IKZE', 5000), h('Zwykły', 5000), h('Zwykły', null)])
    expect(s.unrealized).toBeCloseTo(190, 10)
    expect(s.unpriced).toBe(2)
  })
  it('strata netto na obu opakowaniach: 0 zł, nie kwota ujemna', () => {
    expect(unrealized([h('IKE', -500), h('OKI', -1)]).unrealized).toBe(0)
  })
})

describe('A16: procent przy koszcie 0 i powód braku XIRR', () => {
  const acc: Account = { key: 'B|1', broker: 'B', number: '1', label: 'B 1', wrapper: 'Zwykły' }
  const base = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'B|1' }
  it('pozycja z kosztem 0 i wartością 500 zł: gainPct null, zysk 500 zł; formatowanie nie daje „Infinity”', () => {
    const tx: Tx[] = [{ id: 1, ...base, date: '2026-01-05T10:00:00Z', type: 'BUY', symbol: 'ABC', quantity: 10, price: 0 }]
    const e = new TaxEngine(tx, new Map([[acc.key, acc]]), fx, new Map([['ABC', { symbol: 'ABC', price: 50, currency: 'PLN', asOf: '2026-06-01' }]]) as any, [])
    const hs = e.holdings('2026-06-01')
    expect(hs).toMatchObject([{ symbol: 'ABC', cost: 0, value: 500, gain: 500, gainPct: null }])
    expect([pct(Infinity), pct(-Infinity), pct(NaN), pct(null)]).toEqual(['—', '—', '—', '—'])
    expect(JSON.stringify(hs)).not.toMatch(/Infinity/)
  })
  it('−100 zł 1.01.2026 i +1500 zł 31.12.2026: XIRR ok. 1400% (dawniej brak wyniku)', () => {
    const r = xirrResult([{ date: '2026-01-01', amount: -100 }, { date: '2026-12-31', amount: 1500 }])
    expect(r.reason).toBeUndefined()
    expect(r.rate!).toBeGreaterThan(13.9); expect(r.rate!).toBeLessThan(14.3)
    expect(xirr([{ date: '2026-01-01', amount: -100 }, { date: '2026-12-31', amount: 1500 }])).toBeCloseTo(r.rate!, 9)
  })
  it('zwrot ponad 1 000 000% rocznie: powód „poza zakresem”', () => {
    expect(xirrResult([{ date: '2026-01-01', amount: -100 }, { date: '2026-01-08', amount: 200 }])).toEqual({ rate: null, reason: 'poza zakresem' })
  })
  it('stopa tuż poniżej granicy jest liczona (podwajanie granicy do 10 000)', () => {
    const r = xirrResult([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 100 * 9000 }])
    expect(r.rate!).toBeGreaterThan(8900); expect(r.rate!).toBeLessThan(9100)
  })
  it('powody: za mało przepływów (jeden, same wpłaty), okres krótszy niż dzień', () => {
    expect(xirrResult([{ date: '2026-01-01', amount: -100 }])).toEqual({ rate: null, reason: 'za mało przepływów' })
    expect(xirrResult([{ date: '2026-01-01', amount: -100 }, { date: '2026-03-01', amount: -50 }])).toEqual({ rate: null, reason: 'za mało przepływów' })
    expect(xirrResult([{ date: '2026-01-01T09:00:00Z', amount: -100 }, { date: '2026-01-01T15:00:00Z', amount: 110 }])).toEqual({ rate: null, reason: 'okres krótszy niż dzień' })
  })
  it('zwykłe przypadki bez zmian: +10% w rok, strata −50%', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }])).toBeCloseTo(0.1, 3)
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 500 }])).toBeCloseTo(-0.5, 3)
  })
})

describe('A17: stawka i symulacja OKI', () => {
  it('stawka: 2027 → 0,0085; 2028 przy stopie 5,25% → 0,009975; 2028 przy stopie 0,4% → 0,001 (minimum)', () => {
    expect(okiRate(2027, 0.0525)).toBe(0.0085)
    expect(okiRate(2028, 0.0525)).toBeCloseTo(0.009975, 12)
    expect(okiRate(2028, 0.004)).toBe(0.001)
    expect(okiRate(2035, 0.0525)).toBeCloseTo(0.009975, 12)
    expect(okiRate(2028)).toBeCloseTo(0.19 * OKI.refRate, 12)
  })
  const sim = (extra: Partial<Parameters<typeof simulate>[0]>) => simulate({ amount: 20000, yearly: 0, years: 1, ret: 0, div: 0, pitRate: 0.12, okiQualified: true, exitTaxNow: 0, ...extra }).find(r => r.wrapper === 'OKI')!
  it('obecna wartość OKI 90 000 zł i nowa wpłata 20 000 zł (kwalifikowane, bez wzrostu): podatek od 10 000 zł nadwyżki', () => {
    expect(sim({ okiNow: 90000, startYear: 2027 }).tax).toBeCloseTo(10000 * 0.0085, 8)
    expect(sim({ okiNow: 90000, startYear: 2028, refRate: 0.0525 }).tax).toBeCloseTo(10000 * 0.009975, 8)
    expect(sim({ okiNow: 0 }).tax).toBe(0)
  })
  it('obecne OKI już ponad limitem: symulowanej kwocie przypisany tylko przyrost podstawy (cała nowa kwota)', () => {
    expect(sim({ okiNow: 150000, startYear: 2027 }).tax).toBeCloseTo(20000 * 0.0085, 8)
  })
  it('stawka zmienia się w kolejnych latach symulacji: rok 2027 po 0,85%, rok 2028 według stopy', () => {
    const r = sim({ amount: 200000, years: 2, startYear: 2027, refRate: 0.0525 })
    const t1 = 100000 * 0.0085, t2 = (200000 - t1 - 100000) * 0.009975
    expect(r.tax).toBeCloseTo(t1 + t2, 6)
    expect(r.note).toMatch(/0,85% w 2027 r\., potem 0,9975%/)
  })
  it('aktywo niekwalifikowane: podatek od całej symulowanej kwoty, bez wpływu obecnej wartości OKI', () => {
    expect(sim({ okiQualified: false, okiNow: 90000, startYear: 2027 }).tax).toBeCloseTo(20000 * 0.0085, 8)
  })
  it('ustawienie stopy referencyjnej w kopii: ułamek 0–0,3', () => {
    expect([0, 0.0375, 0.3].every(v => SETTINGS.okiRefRate(v))).toBe(true)
    expect([-0.01, 0.31, '0.05', NaN].some(v => SETTINGS.okiRefRate(v))).toBe(false)
  })
})
