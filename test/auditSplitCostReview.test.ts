import 'fake-indexeddb/auto'
/** Odbiór #302: koszt jednej części nie może stać się kosztem całości (rachunek ręczny, poprawka decyzji), a odłożona kwota nie znika bez słowa. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const { db } = await import('../src/db')
const { buildModel, readModelData } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const A = 'DE0000000001', B = 'DE0000000002', ID = `ABC~${B}`, K = 'X|1§ABC', KB = `X|1§${ID}`
const DEC = { symbol: 'ABC', parts: [{ id: ID, name: 'Drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' }
const pos = (symbol: string, value: number, cost: number | null, isin?: string) => ({ symbol, name: symbol, quantity: 1, price: value, currency: 'PLN', value, valueCurrency: 'PLN', cost, ...(isin ? { isin } : {}) })
const account = async (positions: any[], manual = false) => {
  await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X', wrapper: 'Zwykły', ...(manual ? { manual: true } : {}) } as any)
  await db.snapshots.put({ account: 'X|1', broker: 'X', number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions, ...(manual ? { manual: true } : {}) } as any)
}
const costsNow = async () => (await buildModel(db, await readModelData())).holdings.map(h => [h.symbol, h.costUnknown ? null : h.cost]).sort()
const save = async (d: any) => { const e = await previewSymbolSplit('ABC', d); await saveSymbolSplit('ABC', d, e.print); return e }
const typed = (value: Record<string, number>) => db.meta.put({ key: 'reportCosts', value })
beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

for (const [name, a, costs, merged] of [
  ['180 w stanie, 70 ręcznie', 180, { [KB]: 70 }, 250],
  ['nieznany, 70 ręcznie', null, { [KB]: 70 }, null],
  ['180 i 70 ręcznie', null, { [K]: 180, [KB]: 70 }, 250]] as const) it(`rachunek ręczny ze stanami pod oboma oznaczeniami: ${name}`, async () => {
  await account([pos('ABC', 200, null)], true); await save(DEC)
  await account([pos('ABC', 200, a), pos(ID, 100, null)], true); await typed(costs)
  await save(null)
  expect(await costsNow()).toEqual([['ABC', merged]])
})
it('poprawka decyzji dzieli pozycję wydzielonego waloru: jego koszt całości nie zostaje przy jednej części', async () => {
  await account([pos('ABC', 200, null, A), pos('ABC', 100, null, B)])
  await save({ ...DEC, parts: [{ ...DEC.parts[0], isins: [A, B] }] }); await typed({ [KB]: 250 })
  await save(DEC)
  expect(await costsNow()).toEqual([['ABC', null], [ID, null]])
})
it('odłożony koszt całości, którego cofnięcie nie przywraca, jest wymieniony w podglądzie', async () => {
  await account([pos('ABC', 200, null, A), pos('ABC', 100, null, B)]); await typed({ [K]: 250 }); await save(DEC); await typed({ [KB]: 60 })
  expect((await previewSymbolSplit('ABC', null)).settings.map(c => c.value)).toContain(250)
})
