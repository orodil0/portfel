/**
 * Chwila raportu a czas operacji. Operacje z plików i wpisane ręcznie model liczy w czasie polskim, a raport niesie chwilę UTC:
 * bez wspólnego zegara operacja z ostatnich 1–2 godzin przed raportem była liczona jako późniejsza niż raport. Dane fikcyjne.
 */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db } = await import('../src/db')
const { buildModel, readModelData, syncOpenings, createOpening, reconcile } = await import('../src/model')
const { reportCut } = await import('../src/core/bookDay')
const { SAME_DAY_IN, SAME_DAY_OUT } = await import('../src/core/opening')
import type { Tx } from '../src/core/types'

let n = 0
const op = (at: string, type: Tx['type'], q: number, price: number, source: Tx['source'] = 'csv'): Tx =>
  ({ account: 'P|9', date: at, type, symbol: 'ABC', name: 'ABC', quantity: q, price, currency: 'PLN', fee: 0, amount: 0, source, extId: `t:${++n}` })
const snap = (at: string, q: number, unit: number, broker = 'P') => ({ account: 'P|9', broker, number: '9', asOf: at, cash: 0, cashCurrency: 'PLN', positions: [{ symbol: 'ABC', quantity: q, value: q * 60, valueCurrency: 'PLN', cost: q * unit }] }) as any
const state = async () => { const m = await buildModel(db, await readModelData()), h = m.holdings.find(h => h.symbol === 'ABC'); return [h?.quantity ?? 0, Math.round(h?.cost ?? 0), reconcile(m).filter(r => r.symbol && Math.abs(r.diff) > 1e-9).length] }
const opening = async () => (await db.tx.toArray()).find(t => t.source === 'opening' && t.type === 'BUY')
const REPORT = '2025-06-10T12:00:00.000Z' // 14:00 czasu polskiego

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); n = 0; await db.accounts.put({ key: 'P|9', broker: 'P', number: '9', label: 'P|9', wrapper: 'Zwykły' } as any) })

it('chwila raportu w zegarze operacji: czas polski; XTB i wpis ręczny bez zmian', () => {
  expect(reportCut({ asOf: REPORT, broker: 'PKO' })).toBe('2025-06-10T14:00:00.000Z')
  expect(reportCut({ asOf: '2025-12-10T12:00:00.000Z', broker: 'mBank' })).toBe('2025-12-10T13:00:00.000Z')
  expect(reportCut({ asOf: REPORT, broker: 'XTB' })).toBe(REPORT)
  expect(reportCut({ asOf: '2025-06-10T23:59:59', broker: 'PKO', manual: true })).toBe('2025-06-10T23:59:59')
})

it('podział zapisany z godziną raportu: raport już go uwzględnia, stan 10 szt., koszt 500 zł', async () => {
  await db.tx.add(op(REPORT, 'SPLIT', 2, 0)); await db.snapshots.put(snap(REPORT, 10, 50)); await createOpening(['P|9']); await syncOpenings()
  expect(await state()).toEqual([10, 500, 0])
  expect((await opening())!.note).toContain(SAME_DAY_IN)
  const was = JSON.stringify(await db.tx.toArray()); await syncOpenings(); expect(JSON.stringify(await db.tx.toArray())).toBe(was)
})

it('zakup na godzinę przed raportem jest w raporcie: bilans go nie dubluje', async () => {
  // raport 14:00 czasu polskiego pokazuje 10 szt.; 4 z nich kupiono o 13:00 (11:00 UTC)
  await db.tx.add(op('2025-06-10T11:00:00.000Z', 'BUY', 4, 50)); await db.snapshots.put(snap(REPORT, 10, 50)); await createOpening(['P|9']); await syncOpenings()
  expect((await opening())!.quantity).toBe(6)
  expect(await state()).toEqual([10, 500, 0])
})

it('zakup pół godziny po raporcie zostaje po raporcie', async () => {
  await db.tx.add(op('2025-06-10T12:30:00.000Z', 'BUY', 4, 50)); await db.snapshots.put(snap(REPORT, 10, 50)); await createOpening(['P|9']); await syncOpenings()
  expect((await opening())!.quantity).toBe(10)
  expect((await state())[0]).toBe(14)
})

it('podział później tego samego dnia co raport: liczony po raporcie, wpis bilansu z dopiskiem do sprawdzenia', async () => {
  await db.tx.add(op('2025-06-10T15:00:00.000Z', 'SPLIT', 2, 0)); await db.snapshots.put(snap(REPORT, 10, 50)); await createOpening(['P|9']); await syncOpenings()
  expect((await state())[0]).toBe(20)
  expect((await opening())!.note).toContain(SAME_DAY_OUT)
})

it('podział w innym dniu niż raport: bez dopisku', async () => {
  await db.tx.add(op('2025-06-09T10:00:00.000Z', 'SPLIT', 2, 0)); await db.snapshots.put(snap(REPORT, 10, 50)); await createOpening(['P|9']); await syncOpenings()
  expect(await state()).toEqual([10, 500, 0])
  expect((await opening())!.note).not.toContain('podział akcji w dniu raportu')
})
