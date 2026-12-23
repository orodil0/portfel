import { describe, expect, it } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import { checkTransfers } from '../src/core/transfers'
import { twr, valueSeries } from '../src/core/history'
import type { Account, Tx } from '../src/core/types'

// #64 wariant A z ograniczeniem. Dane fikcyjne.
const acc = (key: string): Account => ({ key, broker: key, number: '1', label: key, wrapper: 'Zwykły' })
const accounts = new Map(['A|1', 'B|1', 'C|1'].map(k => [k, acc(k)]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, { EUR: 4 })
const perf = (tx: Tx[], keep: (a: string) => boolean = () => true) => { const e = new TaxEngine(tx, accounts, fx, new Map(), []); return performance(e, tx, e.holdings('2026-03-01'), fx, keep, '2026-03-01') }
const dep = (account: string, amount: number, date = '2026-01-02'): Tx => ({ ...b, account, date, type: 'DEPOSIT', amount })
const tr = (account: string, amount: number, date = '2026-02-01', currency = 'PLN'): Tx => ({ ...b, account, date, type: 'TRANSFER', amount, currency })

describe('#64: przelew własny jest przepływem, nie zyskiem', () => {
  it('obie strony: A −300, B +300, A+B 0; wynik zerowy w każdym widoku', () => {
    const tx = [dep('A|1', 1000), tr('A|1', -300), tr('B|1', 300), dep('C|1', 20)]
    expect(perf(tx, a => a !== 'C|1').transfersIn).toBe(0)
    expect(perf(tx, a => a === 'A|1').transfersIn).toBe(-300)
    expect(perf(tx, a => a === 'B|1').transfersIn).toBe(300)
    for (const keep of [() => true, (a: string) => a === 'A|1', (a: string) => a === 'B|1', (a: string) => a !== 'C|1']) expect(perf(tx, keep).result).toBeCloseTo(0)
    expect(perf(tx).transfers).toMatchObject({ lone: [], preliminary: false, pairedNet: 0 })
    // widok jednego rachunku: druga strona jest w bazie, poza widokiem – zwykły przepływ, wynik nie jest wstępny
    expect(perf(tx, a => a === 'B|1').transfers).toMatchObject({ preliminary: false, lone: [{ account: 'B|1', outside: true }] })
  })

  it('samotny wpływ +300 na B: saldo +300, zysk 0 – niezależnie od obecności rachunku C', () => {
    const lone = [tr('B|1', 300)]
    const whole = perf(lone)
    expect([whole.result, whole.transfersIn, whole.endValue]).toEqual([0, 300, 300])
    expect(whole.transfers.preliminary).toBe(true)
    expect(whole.transfers.lone).toMatchObject([{ account: 'B|1', amount: 300, outside: false }])
    const withC = [...lone, dep('C|1', 20)]
    expect(perf(withC).result).toBe(0)
    expect(perf(withC, a => a === 'B|1').result).toBe(0)
    expect(perf(withC, a => a === 'C|1').transfers.preliminary).toBe(false)
  })

  it('samotny wypływ liczy się jak wycofanie środków, nie strata', () => {
    const p = perf([dep('A|1', 1000), tr('A|1', -300)])
    expect([p.result, p.endValue, p.transfers.preliminary]).toEqual([0, 700, true])
  })

  it('dwie pary po 300 zł i różne dni: wszystko sparowane w podpowiedzi, suma 0', () => {
    const tx = [dep('A|1', 1000), tr('A|1', -300, '2026-02-01'), tr('B|1', 300, '2026-02-02'), tr('A|1', -300, '2026-02-10'), tr('C|1', 300, '2026-02-11')]
    const p = perf(tx)
    expect(p.transfers.lone).toEqual([]); expect(p.result).toBeCloseTo(0)
    // widok A+B: druga para ma stronę poza widokiem
    const ab = perf(tx, a => a !== 'C|1')
    expect(ab.transfersIn).toBe(-300); expect(ab.transfers.lone).toMatchObject([{ account: 'A|1', date: '2026-02-10', outside: true }]); expect(ab.transfers.preliminary).toBe(false)
  })

  it('zgodność kwot poza oknem dat nie jest parą: obie strony zostają oznaczone', () => {
    const p = perf([dep('A|1', 1000), tr('A|1', -300, '2026-01-05'), tr('B|1', 300, '2026-02-20')])
    expect(p.transfers.lone.length).toBe(2); expect(p.transfers.preliminary).toBe(true); expect(p.result).toBeCloseTo(0)
  })

  it('przewalutowanie z marżą: podpowiedź pary, różnica w zł widoczna jako saldo przelewów', () => {
    const c = checkTransfers([{ account: 'A|1', date: '2026-02-01', currency: 'PLN', amount: -1000, pln: -1000 }, { account: 'B|1', date: '2026-02-01', currency: 'EUR', amount: 248, pln: 992 }], () => true)
    expect(c).toEqual({ lone: [], pairedNet: -8, preliminary: false })
    const far = checkTransfers([{ account: 'A|1', date: '2026-02-01', currency: 'PLN', amount: -1000, pln: -1000 }, { account: 'B|1', date: '2026-02-01', currency: 'EUR', amount: 200, pln: 800 }], () => true)
    expect(far.lone.length).toBe(2)
  })

  it('wykres wartości używa tej samej reguły: samotny wpływ jest przepływem (TWR 0), także w widoku wszystkich rachunków', () => {
    const vs = valueSeries([tr('B|1', 300, '2026-02-01')], () => true, () => null, fx, ['2026-01-31', '2026-02-02', '2026-02-10'], true)
    expect(vs.points.at(-1)!.value).toBe(300)
    expect(vs.points.reduce((s, p) => s + p.flow, 0)).toBe(300)
    expect(twr(vs.points).at(-1)!.value).toBeCloseTo(0)
  })
})

describe('#195: para w tej samej walucie wymaga dwóch rachunków', () => {
  const leg = (account: string, date: string, amount: number, currency = 'PLN', pln = amount) => ({ account, date, currency, amount, pln })
  it('dwie przeciwne operacje w tej samej walucie na jednym rachunku nie są parą – obie strony bez pary, wynik wstępny, suma bez zmian', () => {
    const c = checkTransfers([leg('A|1', '2026-02-01', 5000), leg('A|1', '2026-02-02', -5000)], () => true)
    expect(c.lone.map(l => [l.account, l.amount, l.outside])).toEqual([['A|1', 5000, false], ['A|1', -5000, false]])
    expect(c).toMatchObject({ pairedNet: 0, preliminary: true })
  })
  it('te same kwoty na dwóch rachunkach nadal są parą', () => {
    const c = checkTransfers([leg('A|1', '2026-02-01', -5000), leg('B|1', '2026-02-02', 5000)], () => true)
    expect(c).toMatchObject({ lone: [], pairedNet: 0, preliminary: false })
  })
  it('wymiana walut na jednym rachunku (różne waluty) nadal jest parą', () => {
    const c = checkTransfers([leg('A|1', '2026-02-01', -1000), leg('A|1', '2026-02-01', 248, 'EUR', 992)], () => true)
    expect(c.lone).toEqual([])
  })
  it('wpływ na A i dwa wypływy (z A i z B): parę tworzy wypływ z B, także gdy ten z A jest bliżej w czasie', () => {
    const c = checkTransfers([leg('A|1', '2026-02-02', 5000), leg('A|1', '2026-02-02', -5000), leg('B|1', '2026-02-04', -5000)], () => true)
    expect(c.lone.map(l => [l.account, l.amount])).toEqual([['A|1', -5000]])
  })
})
