/** Audyt #301: koszty wpisane przed kontrolą składu są liczone, ale oznaczone do sprawdzenia. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db, exportAll, importAll, setMeta, getMeta } from '../src/db'
import { ensureCostBasis, saveReportCost } from '../src/costBasis'
import { buildModel, readModelData } from '../src/model'

const acc = 'PKO|1', key = `${acc}§ETFX`
const report = (quantity: number, value: number) => ({ account: acc, broker: 'PKO', number: '1', asOf: '2026-03-09T12:00:00.000Z',
  positions: [{ symbol: 'ETFX', isin: 'IE0000000001', name: 'ETFX', quantity, price: value / quantity, currency: 'PLN', value, valueCurrency: 'PLN', cost: null }] })
const state = async () => { await ensureCostBasis(); const [h] = (await buildModel(db, await readModelData())).holdings; return [h!.gain, !!h!.costUnchecked] }

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await db.accounts.put({ key: acc, broker: 'PKO', number: '1', label: 'PKO', wrapper: 'Zwykły' } as never)
  await db.snapshots.put(report(2, 600) as never)
})

it('stary koszt: zysk liczony jak dotąd, oznaczony; skład dopisany przy starcie nie jest potwierdzeniem', async () => {
  await setMeta('reportCosts', { [key]: 250 })
  expect(await state()).toEqual([350, true])
  expect(await state()).toEqual([350, true])
})
it('potwierdzenie albo nowa kwota zdejmuje oznaczenie i przechodzi przez kopię', async () => {
  await setMeta('reportCosts', { [key]: 250 })
  await ensureCostBasis()
  await saveReportCost(acc, 'ETFX', 250)
  expect(await state()).toEqual([350, false])
  const copy = await exportAll()
  await importAll(JSON.parse(JSON.stringify(copy)))
  expect(await state()).toEqual([350, false])
  await saveReportCost(acc, 'ETFX', 500)
  expect(await state()).toEqual([100, false])
})
it('starsza kopia bez składu pyta ponownie', async () => {
  await saveReportCost(acc, 'ETFX', 250)
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  delete copy.settings.reportCostBasis
  await importAll(copy)
  expect(await getMeta('reportCostBasis', {})).toEqual({})
  expect(await state()).toEqual([350, true])
})
