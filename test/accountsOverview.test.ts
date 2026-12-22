import { describe, expect, it } from 'vitest'
import { accountRows, mapTiles, tileWeights, type AccountRow } from '../src/core/accountsOverview'
import { confirmCapital, type CapitalEntry, type CapitalFlows, type CapitalConfirmed } from '../src/core/capital'
import { buildManualReport } from '../src/core/manualReport'
import { reportHoldings } from '../src/core/reports'
import { performance } from '../src/core/performance'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// Mapa rachunków (dane fikcyjne). A: pełna historia, wpłata 2000 zł, odsetki 100 zł. B: tylko raport, 1000 zł gotówki na 1 grudnia.
// C: pełna historia, wpłata 500 zł i opłata 50 zł. Z: archiwalny. Dzień obliczeń: 18 grudnia 2026.
const acc = (k: string, extra: Partial<Account> = {}): Account => ({ key: `${k}|1`, broker: k, number: '1', label: k, wrapper: 'Zwykły', currency: 'PLN', ...extra })
const A = acc('A'), B = acc('B', { manual: true }), C = acc('C', { wrapper: 'IKE' }), Z = acc('Z', { archived: '2026-01-01' })
const fx = new FX({}, {})
const today = '2026-12-18T12:00:00.000Z'
let id = 0
const cash = (a: Account, date: string, type: Tx['type'], amount: number): Tx => ({ id: ++id, account: a.key, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount, source: 'manual' })
const tx: Tx[] = [cash(A, '2026-01-15', 'DEPOSIT', 2000), cash(A, '2026-06-30', 'INTEREST', 100), cash(C, '2026-03-01', 'DEPOSIT', 500), cash(C, '2026-04-01', 'FEE', -50)]
const E = (mode: CapitalEntry['mode'], when: string, amount: number): CapitalEntry => ({ mode, when, amount })

const build = (entries: CapitalEntry[] = [], opt: { confirm?: boolean; accounts?: Account[]; extra?: Tx[] } = {}) => {
  const accounts = opt.accounts ?? [A, B, C, Z]
  const all = [...tx, ...(opt.extra ?? [])]
  const snap = buildManualReport(B, '2026-12-01', [], 1000, undefined, '2026-12-18')
  const engine = new TaxEngine(all, new Map(accounts.map(a => [a.key, a])), fx, new Map(), [])
  const capital: CapitalFlows = entries.length ? { [B.key]: entries } : {}
  const capitalConfirmed: CapitalConfirmed = entries.length && opt.confirm !== false ? { [B.key]: confirmCapital(entries, '2026-12-01', 'x') } : {}
  const m = { engine, tx: all, holdings: [...engine.holdings(), ...reportHoldings(snap, engine, fx)], fx, accounts, reports: [snap], capital, capitalConfirmed }
  return { m, o: accountRows(m, () => true, today), whole: performance(engine, all, m.holdings, fx, a => a !== Z.key, today, [snap], capital, capitalConfirmed) }
}
const row = (o: ReturnType<typeof accountRows>, a: Account) => o.rows.find(r => r.account === a.key)!

describe('mapa rachunków: wiersze z performance() per rachunek', () => {
  it('kolejność od największej wartości, rodzaj rachunku, archiwalny pominięty, udziały sumują się do 1', () => {
    const { o } = build()
    expect(o.rows.map(r => [r.name, r.kind, r.value])).toEqual([['A', 'Zwykły', 2100], ['B', 'Zwykły', 1000], ['C', 'IKE', 450]])
    expect(o.rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 12)
    expect(row(o, A).share).toBeCloseTo(2100 / 3550, 12)
  })

  it('pełna historia: wpłaty netto, zysk i zysk do wpłat; strata ze znakiem', () => {
    const { o } = build()
    expect([row(o, A).status, row(o, A).netInvested, row(o, A).profit]).toEqual(['ok', 2000, 100])
    expect(row(o, A).profitPct).toBeCloseTo(5, 10)
    expect(row(o, A).xirr).toBeGreaterThan(0)
    expect([row(o, C).netInvested, row(o, C).profit]).toEqual([500, -50])
    expect(row(o, C).profitPct).toBeCloseTo(-10, 10)
  })

  it('rachunek z raportu bez wpłat: wchodzi do wartości i udziału, bez wpłat, zysku, % i XIRR', () => {
    const { o } = build()
    const b = row(o, B)
    expect([b.status, b.value, b.netInvested, b.profit, b.profitPct, b.xirr]).toEqual(['unknown', 1000, null, null, null, null])
    expect(b.share).toBeGreaterThan(0)
  })

  it('wpisane, ale niepotwierdzone wpłaty: nadal bez wyniku, z powodem (#93 etap 2)', () => {
    const b = row(build([E('day', '2026-02-10', 800)], { confirm: false }).o, B)
    expect([b.status, b.profit]).toEqual(['unknown', null])
    expect(b.gap.length).toBeGreaterThan(0)
  })

  it('potwierdzone wpłaty z datami: jak pełna historia, z XIRR', () => {
    const b = row(build([E('day', '2026-02-10', 800)]).o, B)
    expect([b.status, b.netInvested, b.profit, b.undated]).toEqual(['ok', 800, 200, false])
    expect(b.profitPct).toBeCloseTo(25, 10)
    expect(b.xirr).toBeGreaterThan(0)
  })

  it('potwierdzone bez dat: wpłaty i % tak, XIRR nie', () => {
    const b = row(build([E('upto', '2026-11-30', 800)]).o, B)
    expect([b.status, b.profit, b.xirr, b.undated]).toEqual(['ok', 200, null, true])
  })

  it('wpłata nowsza niż ostatnia wycena nie zmienia wpłat ani %, jest pokazana jako oczekująca', () => {
    const b = row(build([E('day', '2026-02-10', 800), E('day', '2026-12-10', 500)]).o, B)
    expect([b.status, b.netInvested, b.profit, b.pending]).toEqual(['ok', 800, 200, 500])
    expect(b.profitPct).toBeCloseTo(25, 10)
  })

  it('wpłaty netto ≤ 0: zysk w zł tak, procentu nie ma', () => {
    const a = row(build([], { extra: [cash(A, '2026-07-01', 'WITHDRAWAL', -2000)] }).o, A)
    expect([a.value, a.netInvested, a.profit, a.profitPct]).toEqual([100, 0, 100, null])
  })

  it('wartość 0: wiersz zostaje, udział 0', () => {
    const D = acc('D')
    const { o } = build([], { accounts: [A, B, C, D] })
    expect([row(o, D).value, row(o, D).share, o.total.count]).toEqual([0, 0, 4])
  })
})

describe('mapa rachunków: wiersz „Razem”', () => {
  for (const [name, entries] of [['bez wpłat na rachunek z raportu', []], ['z potwierdzonymi wpłatami', [E('day', '2026-02-10', 800)]]] as [string, CapitalEntry[]][])
    it(`${name}: wartość = wartość portfela co do grosza, wpłaty i zysk tylko rachunków objętych wynikiem`, () => {
      const { o, whole } = build(entries)
      expect(o.total.value).toBe(whole.endValue)
      expect(o.rows.reduce((s, r) => s + r.value, 0)).toBeCloseTo(o.total.value, 9)
      const cov = o.rows.filter(r => r.profit !== null)
      expect(o.total.covered).toBe(cov.length)
      expect(cov.reduce((s, r) => s + r.profit!, 0)).toBeCloseTo(o.total.profit, 9)
      expect(cov.reduce((s, r) => s + r.netInvested!, 0)).toBeCloseTo(o.total.netInvested, 9)
      expect(o.total.profit).toBeCloseTo(whole.result, 9) // ten sam zysk co w wyniku portfela
      expect(o.total.profitPct).toBeCloseTo((o.total.profit / o.total.netInvested) * 100, 10)
    })

  it('zakres widoku: liczy tylko wskazane rachunki', () => {
    const { m } = build()
    const o = accountRows(m, a => a !== A.key, today)
    expect(o.rows.map(r => r.name)).toEqual(['B', 'C'])
    expect([o.total.value, o.total.covered, o.total.count]).toEqual([1450, 1, 2])
  })
})

describe('mapa rachunków: rachunki o udziale poniżej 3% jako „Pozostałe”', () => {
  const r = (name: string, value: number, total: number, extra: Partial<AccountRow> = {}): AccountRow => ({ account: name + '|1', name, kind: 'Zwykły', value, missingPrices: 0, currency: null, valueCcy: null,
    status: 'ok', netInvested: value * 0.8, profit: value * 0.2, profitPct: 25, xirr: null, undated: false, pending: 0, gap: [], uncosted: 0, share: value / total, ...extra })

  it('dwa małe rachunki łączą się w jeden kafelek z sumą wartości, udziału, wpłat i zysku; duże zostają osobno', () => {
    const rows = [r('Duży', 9000, 10000), r('Średni', 600, 10000), r('Mały', 250, 10000), r('Drobny', 150, 10000)]
    const { tiles, rest } = mapTiles(rows)
    expect(tiles.map(t => t.name)).toEqual(['Duży', 'Średni'])
    expect(rest).toMatchObject({ value: 400, covered: 2, netInvested: 320, profit: 80, profitPct: 25 })
    expect(rest!.accounts.map(t => t.name)).toEqual(['Mały', 'Drobny'])
    expect(rest!.share).toBeCloseTo(0.04)
    // nic nie ginie: kafelki razem mają wartość wszystkich rachunków
    expect(tiles.reduce((s, t) => s + t.value, 0) + rest!.value).toBe(10000)
  })

  it('próg: udział dokładnie 3% ma własny kafelek, 2,99% już nie', () => {
    const rows = [r('A', 9102, 10000), r('B', 300, 10000), r('C', 299, 10000), r('D', 299, 10000)]
    const { tiles, rest } = mapTiles(rows)
    expect(tiles.map(t => t.name)).toEqual(['A', 'B'])
    expect(rest!.accounts.map(t => t.name)).toEqual(['C', 'D'])
  })

  it('jeden mały rachunek zostaje pod własną nazwą; brak małych – brak kafelka zbiorczego', () => {
    expect(mapTiles([r('A', 9900, 10000), r('B', 100, 10000)])).toMatchObject({ tiles: [{ name: 'A' }, { name: 'B' }], rest: null })
    expect(mapTiles([r('A', 6000, 10000), r('B', 4000, 10000)]).rest).toBeNull()
  })

  it('mały rachunek bez wyniku: suma wartości pełna, wpłaty tylko z rachunków z wynikiem, bez procentu', () => {
    const rows = [r('A', 9700, 10000), r('B', 200, 10000), r('C', 100, 10000, { status: 'unknown', netInvested: null, profit: null, profitPct: null })]
    const { rest } = mapTiles(rows)
    expect(rest).toMatchObject({ value: 300, covered: 1, netInvested: 160, profit: 40, profitPct: null })
  })

  it('rachunek o wartości 0 nie ma kafelka i nie wchodzi do „Pozostałych”', () => {
    const { tiles, rest } = mapTiles([r('A', 9800, 10000), r('B', 100, 10000), r('C', 100, 10000), r('Pusty', 0, 10000)])
    expect(tiles.map(t => t.name)).toEqual(['A'])
    expect(rest!.accounts.map(t => t.name)).toEqual(['B', 'C'])
  })
})

describe('mapa rachunków: czytelne minimum pola kafelka', () => {
  it('kafelek poniżej 1,5% sumy jest rysowany jako 1,5%; pozostałe bez zmian', () => {
    expect(tileWeights([9950, 50])).toEqual({ weights: [9950, 150], raised: true })
    expect(tileWeights([6000, 4000])).toEqual({ weights: [6000, 4000], raised: false })
    expect(tileWeights([])).toEqual({ weights: [], raised: false })
  })
})
