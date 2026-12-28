import 'fake-indexeddb/auto'
/** #301: ręczny koszt pozycji z raportu obowiązuje tylko dla składu, przy którym go wpisano. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'

declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const { db, getMeta, exportAll } = await import('../src/db')
const { restoreBackup } = await import('../src/restore')
const { buildModel, readModelData } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const { ensureCostBasis, saveReportCost } = await import('../src/costBasis')

const A = 'DE0000000001', B = 'DE0000000002', ID = `ABC~${B}`, K = 'X|1§ABC'
const DEC = { symbol: 'ABC', parts: [{ id: ID, name: 'Drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' }
const pos = (isin: string, quantity: number, value: number) => ({ symbol: 'ABC', isin, name: 'ABC', quantity, price: value / quantity, currency: 'PLN', value, valueCurrency: 'PLN', cost: null })
const report = (positions: ReturnType<typeof pos>[], month = '03') => db.snapshots.put({ account: 'X|1', broker: 'X', number: '1', asOf: `2026-${month}-09T12:00:00.000Z`, cash: 0, cashCurrency: 'PLN', positions })
const holding = async () => { const h = (await buildModel(db, await readModelData())).holdings; return h.map(x => [x.symbol, x.costUnknown ? null : x.cost, x.gain, x.costStale ?? null]).sort() }
const split = async (next: typeof DEC | null) => { const e = await previewSymbolSplit('ABC', next); await saveSymbolSplit('ABC', next, e.print); return e }
beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X', wrapper: 'Zwykły' })
})

it('inna liczba sztuk: kwota nie jest liczona ani usuwana; potwierdzenie i nowa kwota; sama wycena nic nie zmienia', async () => {
  await report([pos(A, 1, 300)]); await saveReportCost('X|1', 'ABC', 250)
  await report([pos(A, 1, 330)], '04')
  expect(await holding()).toEqual([['ABC', 250, 80, null]])
  await report([pos(A, 2, 600)], '05')
  expect(await holding()).toEqual([['ABC', null, null, 250]])
  expect(await getMeta('reportCosts', {})).toEqual({ [K]: 250 })
  // cofnięcie raportu przywraca zgodność składu
  await report([pos(A, 1, 330)], '04')
  expect(await holding()).toEqual([['ABC', 250, 80, null]])
  await report([pos(A, 2, 600)], '05'); await saveReportCost('X|1', 'ABC', 250)
  expect(await holding()).toEqual([['ABC', 250, 350, null]])
})

it('inny ISIN przy tej samej liczbie też pyta', async () => {
  await report([pos(A, 1, 300)]); await saveReportCost('X|1', 'ABC', 250); await report([pos(B, 1, 300)], '04')
  expect((await holding())[0]![3]).toBe(250)
})

it('starszy koszt: wynik bez zmian, skład zapisany przy uruchomieniu; kopia go przenosi, stara kopia działa', async () => {
  await report([pos(A, 1, 300)]); await db.meta.put({ key: 'reportCosts', value: { [K]: 250 } })
  expect(await holding()).toEqual([['ABC', 250, 50, null]])
  const old = JSON.parse(JSON.stringify(await exportAll()))
  await ensureCostBasis()
  expect(await getMeta('reportCostBasis', {})).toEqual({ [K]: { quantity: 1, isins: { [A]: 1 } } })
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  await db.meta.clear(); await restoreBackup(copy); await report([pos(A, 2, 600)], '04')
  expect((await holding())[0]![3]).toBe(250)
  await restoreBackup(old); await ensureCostBasis()
  expect(await holding()).toEqual([['ABC', 250, 50, null]])
})

for (const [name, next, merged] of [
  ['bez zmian', [pos(A, 1, 200), pos(B, 1, 100)], ['ABC', 250, 50, null]],
  ['inna wycena', [pos(A, 1, 210), pos(B, 1, 100)], ['ABC', 250, 60, null]],
  ['pierwszy papier 2 szt', [pos(A, 2, 400), pos(B, 1, 100)], ['ABC', null, null, 250]]] as const) it(`koszt całości odłożony w rozdziale: ${name} – podgląd pokazuje to, co zapis`, async () => {
  await report([pos(A, 1, 200), pos(B, 1, 100)]); await saveReportCost('X|1', 'ABC', 250); await split(DEC)
  await report([...next], '04')
  const e = await split(null)
  expect(await holding()).toEqual([[...merged]])
  expect(e.holdings.after.map(h => h.cost)).toEqual([merged[1]])
  expect(!!e.settings.find(c => c.setting === 'reportCosts')?.stale).toBe(merged[3] !== null)
})

it('cofnięcie nie sumuje kwoty wpisanej przy innym składzie', async () => {
  await report([pos(A, 1, 200), pos(B, 1, 100)]); await split(DEC)
  await saveReportCost('X|1', 'ABC', 180); await saveReportCost('X|1', ID, 70)
  await report([pos(A, 2, 400), pos(B, 1, 100)], '04')
  expect(await holding()).toEqual([['ABC', null, null, 180], [ID, 70, 30, null]])
  await split(null)
  expect(await holding()).toEqual([['ABC', null, null, null]])
})
