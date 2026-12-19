import { describe, expect, it } from 'vitest'
import { coverage, type CapitalEntry, type CapitalFlows } from '../src/core/capital'
import { buildManualReport } from '../src/core/manualReport'
import { reportHoldings } from '../src/core/reports'
import { performance } from '../src/core/performance'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// #93 „B etapami”, etap 1 (dane fikcyjne): wspólna reguła pokrycia zakresu wpisów ostatnią wyceną.
// Rachunek B tylko z raportu: 1000 zł gotówki na 1 grudnia; dzień obliczeń 18 grudnia. Rachunek A: pełna historia, wpłata 2000 zł w styczniu.
const A: Account = { key: 'A|1', broker: 'A', number: '1', label: 'A', wrapper: 'Zwykły', currency: 'PLN' }
const B: Account = { key: 'B|1', broker: 'B', number: '1', label: 'B', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const fx = new FX({}, {})
const E = (mode: CapitalEntry['mode'], when: string, amount: number): CapitalEntry => ({ mode, when, amount })
const txA: Tx[] = [{ id: 1, account: A.key, date: '2026-01-15T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 2000, source: 'manual' }]
const run = (entries: CapitalEntry[], opt: { both?: boolean; asOf?: string; cash?: number; today?: string } = {}) => {
  const snap = buildManualReport(B, opt.asOf ?? '2026-12-01', [], opt.cash ?? 1000, undefined, opt.today ?? '2026-12-18')
  const tx = opt.both ? txA : []
  const engine = new TaxEngine(tx, new Map([[A.key, A], [B.key, B]]), fx, new Map(), [])
  const capital: CapitalFlows = entries.length ? { [B.key]: entries } : {}
  return performance(engine, tx, [...engine.holdings(), ...reportHoldings(snap, engine, fx)], fx, () => true, (opt.today ?? '2026-12-18') + 'T12:00:00.000Z', [snap], capital)
}

describe('#93 etap 1: rachunek z raportów wchodzi do wyniku tylko przy pokrytym zakresie', () => {
  const table: [string, CapitalEntry[], { untracked: number; result: number; inResult: boolean; gap?: RegExp }][] = [
    ['brak wpisów', [], { untracked: 1000, result: 0, inResult: false }],
    ['1000 zł w lutym i 500 zł 10 grudnia', [E('day', '2026-02-10', 1000), E('day', '2026-12-10', 500)], { untracked: 0, result: 0, inResult: true }],
    ['tylko wpłata 500 zł 10 grudnia', [E('day', '2026-12-10', 500)], { untracked: 1000, result: 0, inResult: false, gap: /późniejsze niż ostatnia wycena \(01\.12\.2026\)/ }],
    ['tylko wypłata 500 zł 10 grudnia', [E('day', '2026-12-10', -500)], { untracked: 1000, result: 0, inResult: false, gap: /późniejsze niż ostatnia wycena/ }],
    ['suma 1500 zł do 10 grudnia', [E('upto', '2026-12-10', 1500)], { untracked: 1000, result: 0, inResult: false, gap: /suma do 10\.12\.2026 obejmuje dni po ostatniej wycenie \(01\.12\.2026\)/ }],
    ['kwota roczna 1500 zł za 2026', [E('year', '2026', 1500)], { untracked: 1000, result: 0, inResult: false, gap: /kwota za rok 2026 obejmuje okres do 31\.12\.2026.*potrzebna wycena z 31\.12\.2026 albo późniejsza/ }],
    ['tylko 1000 zł w lutym', [E('day', '2026-02-10', 1000)], { untracked: 0, result: 0, inResult: true }],
  ]
  for (const [name, entries, want] of table) it(`${name}: sam rachunek i z drugim rachunkiem – bez zysku ani straty z niczego`, () => {
    const p = run(entries)
    expect([p.endValue, p.untracked, p.result]).toEqual([1000, want.untracked, want.result])
    expect(p.capitalAccounts).toEqual(want.inResult ? [B.key] : [])
    if (want.gap) { expect(p.capitalGaps).toHaveLength(1); expect(p.capitalGaps[0].missing.join(' ')).toMatch(want.gap) } else expect(p.capitalGaps).toEqual([])
    const both = run(entries, { both: true })
    expect([both.endValue, both.result]).toEqual([3000, 0])
    expect(both.xirr ?? 0).toBeCloseTo(0, 6)
  })

  it('operacja późniejsza niż wycena nadal jest pokazana jako oczekująca, także gdy rachunek jest poza wynikiem', () => {
    expect(run([E('day', '2026-12-10', 500)]).pendingCapital).toEqual([{ account: B.key, date: '2026-12-10', amount: 500, asOf: '2026-12-01' }])
  })

  it('kwota roczna: pokrywa ją dopiero wycena z 31 grudnia albo późniejsza – bez tolerancji dni', () => {
    const y = [E('year', '2026', 1500)]
    expect(coverage(y, '2026-12-30T23:59:59').ok).toBe(false)
    expect(coverage(y, '2026-12-31T23:59:59').ok).toBe(true)
    expect(coverage(y, '2027-01-02T23:59:59').ok).toBe(true)
    const p = run(y, { asOf: '2026-12-31', today: '2027-01-05' })
    expect([p.untracked, p.result, p.capitalGaps]).toEqual([0, -500, []]) // pełne pokrycie: wynik kwotowy z sumy…
    expect(p.xirrExcluded).toEqual([B.key]); expect(p.xirr).toBeNull()        // …bez XIRR (brak dat operacji)
    // jeden niepokryty rok wyłącza cały rachunek – kwoty nie dzielimy proporcjonalnie
    expect(coverage([E('year', '2025', 1000), E('year', '2026', 500)], '2026-12-01T23:59:59')).toMatchObject({ ok: false, capital: null })
  })

  it('suma do dnia wyceny jest pokryta; dzień później – nie', () => {
    expect(coverage([E('upto', '2026-12-01', 1500)], '2026-12-01T23:59:59').ok).toBe(true)
    expect(coverage([E('upto', '2026-12-02', 1500)], '2026-12-01T23:59:59').ok).toBe(false)
    const p = run([E('upto', '2026-12-01', 900)])
    expect([p.untracked, p.result]).toEqual([0, 100])
  })

  it('nowsza wycena pokrywa wpis z 10 grudnia – rachunek wraca do wyniku', () => {
    // sama nowsza wycena nie daje 0 zł: bez wcześniejszych wpłat całe saldo ponad wpis jest wynikiem (uwaga audytora; rozstrzyga etap 2)
    const p = run([E('day', '2026-12-10', 500)], { asOf: '2026-12-11', cash: 1500 })
    expect([p.capitalAccounts, p.result]).toEqual([[B.key], 1000])
    const q = run([E('day', '2026-02-10', 1000), E('day', '2026-12-10', 500)], { asOf: '2026-12-11', cash: 1500 })
    expect(q.result).toBe(0)
    // wypłata: saldo 500 zł i ta sama wcześniejsza wpłata → 0 zł
    expect(run([E('day', '2026-02-10', 1000), E('day', '2026-12-10', -500)], { asOf: '2026-12-11', cash: 500 }).result).toBe(0)
  })
})
