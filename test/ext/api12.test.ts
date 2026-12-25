/** Testy zgodności części interfejsu dodanej w wersji 1.2: wpłaty na IKE i IKZE z datami, rachunkami i brakami historii. Dane są fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { HostApi } from '../../src/ext/api-v1'
import { createHost } from '../../src/ext/host'

const { db, setMeta } = await import('../../src/db')
const { buildModel } = await import('../../src/model')

const t = (account: string, date: string, type: string, extra: Record<string, unknown> = {}) => ({ account, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...extra }) as never
const settings: Record<string, unknown> = {}
let host: HostApi
const keyOf = async (date: string) => {
  const m = await buildModel()
  return m.engine.cash.find(e => e.date.startsWith(date))!.key!
}

beforeAll(async () => {
  const acc = (n: string, label: string, wrapper: string) => ({ key: `Test|${n}`, broker: 'Test', number: n, label, wrapper, manual: true, currency: 'PLN' }) as never
  await db.accounts.bulkPut([acc('1', 'Pełne', 'IKE'), acc('2', 'Przeniesione', 'IKE'), acc('3', 'Z bilansem', 'IKE'), acc('4', 'Z raportu', 'IKE'), acc('5', 'IKZE', 'IKZE'), acc('6', 'Zwykły', 'Zwykły')])
  await db.tx.bulkAdd([
    t('Test|1', '2024-03-01', 'DEPOSIT', { amount: 5000 }), t('Test|1', '2025-03-01', 'DEPOSIT', { amount: 6000 }),
    t('Test|1', '2025-04-01', 'WITHDRAWAL', { amount: -1000 }), t('Test|1', '2025-05-01', 'WITHDRAWAL', { amount: -300 }),
    t('Test|2', '2025-06-01', 'TRANSFER', { amount: 9000 }), t('Test|2', '2026-06-01', 'TRANSFER', { amount: 700 }), t('Test|2', '2026-07-01', 'TRANSFER', { amount: 800 }),
    t('Test|3', '2025-01-01', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100, source: 'opening' }), t('Test|3', '2026-02-01', 'DEPOSIT', { amount: 400 }),
    t('Test|5', '2025-02-01', 'DEPOSIT', { amount: 2000 }), t('Test|6', '2025-02-01', 'DEPOSIT', { amount: 50000 }),
  ])
  await db.snapshots.put({ account: 'Test|4', broker: 'Test', number: '4', asOf: '2026-10-01T12:00:00.000Z', cash: 10, positions: [] } as never)
  settings.wrapperFlows = { [await keyOf('2025-05-01')]: 'zwrot nadpłaty', [await keyOf('2025-06-01')]: 'przeniesienie', [await keyOf('2026-06-01')]: 'wpłata' }
  const model = await buildModel()
  host = createHost({
    model: () => model, now: () => '2026-12-01T12:00:00.000Z', setting: async <T,>(key: string, def: T) => (settings[key] as T) ?? def,
    series: async () => null, price: async () => null, wealth: async () => ({ items: [], rates: {}, index: null }),
    storage: { get: async () => undefined, set: async () => {}, delete: async () => {}, keys: async () => [] }, onChange: () => () => {}, openView: () => {},
  })
})

describe('HostApi 1.2: wpłaty na IKE i IKZE', () => {
  it('operacje z datą i rachunkiem; przeniesienie i wypłata nie są wpłatą, zwrot nadpłaty ją obniża', async () => {
    const c = await host.wrappers.contributions('IKE')
    expect(c.flows.map(f => [f.date, f.account, f.kind, f.pln, f.countedPln, f.undecided])).toEqual([
      ['2024-03-01', 'Test|1', 'deposit', 5000, 5000, false],
      ['2025-03-01', 'Test|1', 'deposit', 6000, 6000, false],
      ['2025-04-01', 'Test|1', 'withdrawal', 1000, 0, false],
      ['2025-05-01', 'Test|1', 'refund', 300, -300, false],
      ['2025-06-01', 'Test|2', 'moved', 9000, 0, false],
      ['2026-02-01', 'Test|3', 'deposit', 400, 400, false],
      ['2026-06-01', 'Test|2', 'transfer', 700, 700, false],
      ['2026-07-01', 'Test|2', 'transfer', 800, 800, true],
    ])
    expect(Object.isFrozen(c) && Object.isFrozen(c.flows) && Object.isFrozen(c.flows[0])).toBe(true)
  })
  it('suma roku równa się wykorzystaniu limitu z `limits`', async () => {
    for (const w of ['IKE', 'IKZE'] as const) {
      const c = await host.wrappers.contributions(w)
      for (const year of [2023, 2024, 2025, 2026]) {
        const paid = (await host.wrappers.limits(year)).find(l => l.wrapper === w)!.paid
        expect(Math.max(0, c.flows.filter(f => f.date.startsWith(String(year))).reduce((s, f) => s + f.countedPln, 0)), `${w} ${year}`).toBeCloseTo(paid, 6)
      }
    }
  })
  it('braki historii każdego rachunku', async () => {
    const { accounts } = await host.wrappers.contributions('IKE')
    expect(Object.fromEntries(accounts.map(a => [a.label, a.gaps]))).toEqual({ 'Pełne': [], 'Przeniesione': ['moved', 'undecided'], 'Z bilansem': ['opening'], 'Z raportu': ['report'] })
  })
  it('sumy wpisane przez użytkownika są osobno, tylko dla danego konta', async () => {
    settings.wrapperPaid = { 'IKE|2025': 111, 'IKE|2020': 7, 'IKZE|2025': 5 }
    expect((await host.wrappers.contributions('IKE')).manual).toEqual([{ year: 2020, paidPln: 7 }, { year: 2025, paidPln: 111 }])
    expect((await host.wrappers.contributions('IKZE')).manual).toEqual([{ year: 2025, paidPln: 5 }])
    delete settings.wrapperPaid
  })
  it('rachunek wyłączony z powodu braku kursu ma znak „unpriced”, a po odzyskaniu kursu jego wpłata wraca', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
    await db.accounts.put({ key: 'Test|7', broker: 'Test', number: '7', label: 'Walutowe', wrapper: 'IKE', manual: true, currency: 'GBP' } as never)
    await db.tx.add(t('Test|7', '2026-03-10', 'DEPOSIT', { amount: 100, currency: 'GBP' }))
    const read = async () => {
      const model = await buildModel()
      const h = createHost({ model: () => model, now: () => '2026-12-01T12:00:00.000Z', setting: async <T,>(key: string, def: T) => (settings[key] as T) ?? def,
        series: async () => null, price: async () => null, wealth: async () => ({ items: [], rates: {}, index: null }),
        storage: { get: async () => undefined, set: async () => {}, delete: async () => {}, keys: async () => [] }, onChange: () => () => {}, openView: () => {} })
      const c = await h.wrappers.contributions('IKE')
      return { flagged: c.accounts.filter(a => a.gaps.includes('unpriced')).map(a => a.label), own: c.flows.filter(f => f.account === 'Test|7').map(f => f.countedPln), first: c.flows[0] }
    }
    const without = await read()
    expect(without).toMatchObject({ flagged: ['Walutowe'], own: [], first: { account: 'Test|1', countedPln: 5000 } })
    await setMeta('fx', { GBP: { '2026-03-09': 5, '2026-03-10': 5, '2026-11-30': 5 } })
    const back = await read()
    expect(back).toMatchObject({ flagged: [], own: [500], first: { account: 'Test|1', countedPln: 5000 } })
    vi.unstubAllGlobals()
  })
  it('inne opakowanie to błąd, nie pusta lista', async () => {
    await expect(host.wrappers.contributions('OKI' as never)).rejects.toThrow(RangeError)
  })
})
