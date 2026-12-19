import { describe, expect, it } from 'vitest'
import { capitalSig, confirmCapital, coverage, validConfirmation, type CapitalConfirmation, type CapitalEntry, type CapitalFlows } from '../src/core/capital'
import { SETTINGS } from '../src/core/backup'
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
/** `conf`: domyślnie kompletność potwierdzona do dnia wyceny (gdy są wpisy); null = bez potwierdzenia. */
const run = (entries: CapitalEntry[], opt: { both?: boolean; asOf?: string; cash?: number; today?: string; conf?: CapitalConfirmation | null } = {}) => {
  const snap = buildManualReport(B, opt.asOf ?? '2026-12-01', [], opt.cash ?? 1000, undefined, opt.today ?? '2026-12-18')
  const tx = opt.both ? txA : []
  const engine = new TaxEngine(tx, new Map([[A.key, A], [B.key, B]]), fx, new Map(), [])
  const capital: CapitalFlows = entries.length ? { [B.key]: entries } : {}
  return performance(engine, tx, [...engine.holdings(), ...reportHoldings(snap, engine, fx)], fx, () => true, (opt.today ?? '2026-12-18') + 'T12:00:00.000Z', [snap], capital,
    opt.conf === null ? {} : opt.conf ? { [B.key]: opt.conf } : entries.length ? { [B.key]: confirmCapital(entries, opt.asOf ?? '2026-12-01', 'x') } : {})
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
    expect(coverage(y, '2026-12-31T23:59:59', confirmCapital(y, '2026-12-31', 'x')).ok).toBe(true)
    expect(coverage(y, '2027-01-02T23:59:59', confirmCapital(y, '2027-01-02', 'x')).ok).toBe(true)
    const p = run(y, { asOf: '2026-12-31', today: '2027-01-05' })
    expect([p.untracked, p.result, p.capitalGaps]).toEqual([0, -500, []]) // pełne pokrycie: wynik kwotowy z sumy…
    expect(p.xirrExcluded).toEqual([B.key]); expect(p.xirr).toBeNull()        // …bez XIRR (brak dat operacji)
    // jeden niepokryty rok wyłącza cały rachunek – kwoty nie dzielimy proporcjonalnie
    expect(coverage([E('year', '2025', 1000), E('year', '2026', 500)], '2026-12-01T23:59:59')).toMatchObject({ ok: false, capital: null })
  })

  it('suma do dnia wyceny jest pokryta; dzień później – nie', () => {
    expect(coverage([E('upto', '2026-12-01', 1500)], '2026-12-01T23:59:59', confirmCapital([E('upto', '2026-12-01', 1500)], '2026-12-01', 'x')).ok).toBe(true)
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

// #93 „B etapami”, etap 2: pokryty zakres nie wystarcza – pojedynczy wpis nie dowodzi, że nie było innych wpłat.
describe('#93 etap 2: potwierdzenie kompletności wpłat per rachunek i okres', () => {
  const feb = [E('day', '2026-02-10', 1000)]
  it('ta sama wycena i te same wpisy: bez potwierdzenia rachunek jest poza wynikiem, z potwierdzeniem – w wyniku', () => {
    const without = run(feb, { conf: null }), withConf = run(feb)
    expect([without.untracked, without.result, without.capitalAccounts]).toEqual([1000, 0, []])
    expect(without.capitalGaps[0].missing[0]).toMatch(/kompletność wpisów jest niepotwierdzona.*do 01\.12\.2026/)
    expect([withConf.untracked, withConf.result, withConf.capitalAccounts, withConf.capitalGaps]).toEqual([0, 0, [B.key], []])
    // przykład z 3/4: wpis 500 zł z 10.12, wycena 1500 zł z 11.12 – bez potwierdzenia nie powstaje +1000 zł zysku
    const single = [E('day', '2026-12-10', 500)]
    expect(run(single, { asOf: '2026-12-11', cash: 1500, conf: null }).result).toBe(0)
    expect(run(single, { asOf: '2026-12-11', cash: 1500, both: true, conf: null })).toMatchObject({ result: 0, endValue: 3500 })
    expect(run(single, { asOf: '2026-12-11', cash: 1500 }).result).toBe(1000) // dopiero po jawnym potwierdzeniu, że innych wpłat nie było
  })

  it('zmiana wpisów objętych potwierdzeniem unieważnia je; wpis oczekujący (po wycenie) – nie', () => {
    const conf = confirmCapital(feb, '2026-12-01', 'x')
    expect(coverage(feb, '2026-12-01T23:59:59', conf).ok).toBe(true)
    const more = [...feb, E('day', '2026-06-01', 200)]
    expect(coverage(more, '2026-12-01T23:59:59', conf)).toMatchObject({ ok: false, missing: [expect.stringMatching(/wpisy zmieniły się po potwierdzeniu kompletności \(do 01\.12\.2026\)/)] })
    expect(coverage([E('day', '2026-02-10', 900)], '2026-12-01T23:59:59', conf).ok).toBe(false)
    expect(coverage([...feb, E('day', '2026-12-10', 500)], '2026-12-01T23:59:59', conf)).toMatchObject({ ok: true, pending: [{ date: '2026-12-10', amount: 500 }] })
    expect(run(more, { conf }).result).toBe(0) // rachunek wraca poza wynik zamiast liczyć stratę 200 zł z niepotwierdzonych danych
  })

  it('nowsza wycena wykracza poza potwierdzony okres: potrzebne potwierdzenie do nowego dnia', () => {
    const conf = confirmCapital(feb, '2026-12-01', 'x')
    const c = coverage(feb, '2026-12-11T23:59:59', conf)
    expect(c.ok).toBe(false); expect(c.missing[0]).toMatch(/obejmuje okres do 01\.12\.2026, a ostatnia wycena jest z 11\.12\.2026/)
    expect(coverage(feb, '2026-12-11T23:59:59', confirmCapital(feb, '2026-12-11', 'x')).ok).toBe(true)
  })

  it('zerowy kapitał wymaga osobnego potwierdzenia; brak wpisów bez niego to nadal „poza wynikiem”', () => {
    expect(run([], {}).capitalAccounts).toEqual([])
    const zero = confirmCapital([], '2026-12-01', 'x')
    expect(zero).toMatchObject({ zero: true, sig: '' })
    const p = run([], { conf: zero })
    expect([p.capitalAccounts, p.untracked, p.result, p.netInvested]).toEqual([[B.key], 0, 1000, 0])
    // po dopisaniu wpisu potwierdzenie zera przestaje obowiązywać
    expect(coverage(feb, '2026-12-01T23:59:59', zero)).toMatchObject({ ok: false, missing: [expect.stringMatching(/niepotwierdzona/)] })
    // potwierdzenie zwykłe nie udaje potwierdzenia zera
    expect(coverage([], '2026-12-01T23:59:59', { through: '2026-12-01', at: 'x', sig: '' }).ok).toBe(false)
    expect(coverage([], '2026-12-11T23:59:59', zero).missing[0]).toMatch(/obejmuje okres do 01\.12\.2026/)
  })

  it('reguły etapu 1 mają pierwszeństwo: niepokrytego zakresu nie naprawia potwierdzenie', () => {
    const y = [E('year', '2026', 1500)]
    expect(coverage(y, '2026-12-01T23:59:59', confirmCapital(y, '2026-12-01', 'x')).missing).toEqual([expect.stringMatching(/kwota za rok 2026/)])
  })

  it('odcisk i zapis w kopii', () => {
    expect(capitalSig([E('day', '2026-02-10', 1000), E('day', '2026-12-10', 500)], '2026-12-01')).toBe('day:2026-02-10:1000')
    expect(validConfirmation(confirmCapital(feb, '2026-12-01', '2026-12-18T10:00:00Z'))).toBe(true)
    expect(SETTINGS.capitalConfirmed({ 'B|1': confirmCapital(feb, '2026-12-01', 'x') })).toBe(true)
    expect(SETTINGS.capitalConfirmed({ 'B|1': { through: 'wczoraj', at: 'x', sig: '' } })).toBe(false)
  })
})
