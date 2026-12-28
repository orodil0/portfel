import { setPaperNames } from '../src/core/paperId'
/** 14: jedna funkcja obniżenia podatku (kafelek na pulpicie, „Optymalizuj”, symulacja sprzedaży). Dane fikcyjne, wszystko w PLN. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Loss, Tx } from '../src/core/types'

const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
const accounts = new Map([acc('Test|1'), acc('IKE|3', 'IKE')].map(a => [a.key, a]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const tx: Tx[] = [
  { ...b, account: 'Test|1', date: '2026-01-10', type: 'BUY', symbol: 'ZYSK', quantity: 1, price: 1000 },
  { ...b, account: 'Test|1', date: '2026-06-10', type: 'SELL', symbol: 'ZYSK', quantity: 1, price: 5189 },
  { ...b, account: 'Test|1', date: '2026-02-10', type: 'BUY', symbol: 'STRATA', quantity: 1, price: 1000 },
]
const engine = (losses: Loss[] = [], more: Tx[] = []) => new TaxEngine([...more, ...tx], accounts, new FX({}, {}), new Map(), losses, {})
const losing = { wrapper: 'Zwykły', gain: -498.8 }

describe('14: harvest = różnica dwóch wyliczeń PIT-38', () => {
  it('dochód 4189 zł (podatek 796 zł), strata do realizacji 498,80 zł: obniżka 95,00 zł, a nie 19% × 498,80 = 94,77 zł', () => {
    const e = engine(), h = e.harvest(2026, [losing], '2026-06-15')
    expect(e.pit38(2026).taxTotal).toBe(796)
    expect(h).toMatchObject({ losses: 498.8, count: 1, unpriced: 0, taxBefore: 796, taxAfter: 701, saving: 95 })
    expect(h.saving).toBe(e.pit38(2026).taxTotal - e.pit38(2026, -498.8).taxTotal)
  })
  it('symulacja sprzedaży tej samej pozycji daje tę samą kwotę; po − przed = zmiana co do grosza', () => {
    const e = engine(), sim = e.simulateSale('Test|1', 'STRATA', 1, 501.2, 'PLN', '2026-12-20T10:00:00.000Z')
    expect(sim.taxBefore).toBe(796)
    expect(sim.taxAfter).toBe(701)
    expect(sim.taxDelta).toBe(sim.taxAfter - sim.taxBefore)
    expect(-sim.taxDelta).toBe(e.harvest(2026, [losing], '2026-06-15').saving)
  })
  it('liczą się tylko rachunki zwykłe z wyceną: IKE, pozycje z raportu i pozycje bez ceny pominięte (bez ceny – policzone osobno)', () => {
    const h = engine().harvest(2026, [losing, { wrapper: 'IKE', gain: -5000 }, { wrapper: 'Zwykły', gain: -700, fromReport: '2026-12-01' }, { wrapper: 'Zwykły', gain: null }, { wrapper: 'Zwykły', gain: 300 }], '2026-06-15')
    expect(h).toMatchObject({ losses: 498.8, count: 1, unpriced: 1, saving: 95 })
  })
  it('strata większa niż dochód roku obniża podatek najwyżej do zera', () => {
    const h = engine().harvest(2026, [{ wrapper: 'Zwykły', gain: -10_000 }], '2026-06-15')
    expect(h).toMatchObject({ taxBefore: 796, taxAfter: 0, saving: 796 })
  })
  it('bez strat i bez dochodu: 0', () => {
    expect(engine().harvest(2026, [{ wrapper: 'Zwykły', gain: 100 }], '2026-06-15').saving).toBe(0)
    expect(engine().harvest(2025, [losing], '2026-06-15').saving).toBe(0)
  })
  it('uwzględnia odliczenie potwierdzonej straty z lat ubiegłych (A02): podstawa jest już niższa, więc obniżka też', () => {
    const prior: Tx[] = [
      { ...b, account: 'Test|1', date: '2025-01-10', type: 'BUY', symbol: 'DAWNA', quantity: 1, price: 9000 },
      { ...b, account: 'Test|1', date: '2025-06-10', type: 'SELL', symbol: 'DAWNA', quantity: 1, price: 1000 }]
    const e = engine([{ year: 2025, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000 }], prior)
    const p = e.pit38(2026), h = e.harvest(2026, [losing], '2026-06-15')
    expect(p.lossDeduction).toBe(4000)
    expect(h.taxBefore).toBe(p.taxTotal)
    expect(h.saving).toBe(p.taxTotal - e.pit38(2026, -498.8).taxTotal)
    expect(h.saving).toBeLessThanOrEqual(p.taxTotal)
  })
})

describe('harvest liczy tylko pozycje, których sprzedaż rozliczy się jeszcze w tym roku (reguła symulatora)', () => {
  const pl = { wrapper: 'Zwykły', gain: -498.8, symbol: 'STRATA.PL', priceCurrency: 'PLN' }, us = { wrapper: 'Zwykły', gain: -300, symbol: 'LOSS.US', priceCurrency: 'USD' }
  it('28.12.2026 (ostatnia sesja GPW rozliczana w roku): strata liczy się w całości – 95,00 zł', () => {
    expect(engine().harvest(2026, [pl], '2026-12-28')).toMatchObject({ saving: 95, taxBefore: 796, taxAfter: 701, count: 1, later: { count: 0, losses: 0 } })
  })
  it('30.12.2026: sprzedaż na GPW rozliczy się 5.01.2027 – oszczędność za 2026 wynosi 0 zł, strata jest pokazana osobno; symulator mówi to samo', () => {
    const e = engine(), h = e.harvest(2026, [pl], '2026-12-30')
    expect(h).toMatchObject({ saving: 0, taxBefore: 796, taxAfter: 796, losses: 0, count: 0, later: { count: 1, losses: 498.8 } })
    const sim = e.simulateSale('Test|1', 'STRATA', 1, 501.2, 'PLN', '2026-12-30T12:00:00.000Z')
    expect([sim.year, sim.settles]).toEqual([2027, '2027-01-05'])
  })
  it('portfel mieszany 30.12.2026: GPW już w 2027, USA (T+1) jeszcze w 2026 – liczy się tylko strata z USA', () => {
    const h = engine().harvest(2026, [pl, us], '2026-12-30')
    expect(h).toMatchObject({ losses: 300, count: 1, later: { count: 1, losses: 498.8 } })
    expect(h.saving).toBe(h.taxBefore - engine().pit38(2026, -300).taxTotal)
    // 31.12: także USA rozlicza się w 2027
    expect(engine().harvest(2026, [pl, us], '2026-12-31')).toMatchObject({ saving: 0, later: { count: 2 } })
  })
  it('wydzielony walor (#68) i papier spoza sesji: rynek z symbolu z pliku; obligacja detaliczna liczy się do końca roku', () => {
    setPaperNames([['ABC.DE~DE0000000002', 'Wydzielony']])
    const h = engine().harvest(2026, [{ ...us, symbol: 'ABC.DE~DE0000000002' }, { wrapper: 'Zwykły', gain: -100, symbol: 'EDO1036', priceCurrency: 'PLN' }], '2026-12-30')
    expect(h).toMatchObject({ losses: 100, count: 1, later: { count: 1, losses: 300 } })
  })
})
