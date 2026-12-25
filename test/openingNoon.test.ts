/**
 * Wpis bilansu otwarcia a reguła „operacja bez godziny” (sortTx). Data wpisu bilansu pochodzi od programu – chwila raportu
 * albo sekunda przed pierwszą operacją – więc południe w tej dacie nie znaczy „brak godziny”. Dane fikcyjne.
 */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db } = await import('../src/db')
const { buildModel, readModelData, syncOpenings, createOpening, reconcile } = await import('../src/model')
const { sortTx } = await import('../src/core/lots')
import type { Tx } from '../src/core/types'

let n = 0
const op = (at: string, type: Tx['type'], q: number, price: number, source: Tx['source'] = 'csv'): Tx =>
  ({ account: 'P|9', date: at, type, symbol: 'ABC', name: 'ABC', quantity: q, price, currency: 'PLN', fee: 0, amount: 0, source, extId: `t:${++n}` })
const snap = (at: string, q: number, unit: number, broker = 'P') => ({ account: 'P|9', broker, number: '9', asOf: at, cash: 0, cashCurrency: 'PLN', positions: [{ symbol: 'ABC', quantity: q, value: q * 60, valueCurrency: 'PLN', cost: q * unit }] }) as any
const state = async () => { const m = await buildModel(db, await readModelData()), h = m.holdings.find(h => h.symbol === 'ABC'); return [h?.quantity ?? 0, reconcile(m).filter(r => r.symbol && Math.abs(r.diff) > 1e-9).length, m.engine.pit38(2025).uncosted] }

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); n = 0; await db.accounts.put({ key: 'P|9', broker: 'P', number: '9', label: 'P|9', wrapper: 'Zwykły' } as any) })

it('sortTx: wpis bilansu z południa zostaje na swoim miejscu, reguła dnia działa osobno przed nim i po nim', () => {
  const day = '2025-06-10', at = (h: string) => `${day}T${h}:00.000Z`
  const opening = { ...op(at('12:00'), 'BUY', 40, 50), source: 'opening' as const }
  // 10:00 UTC = południe czasu polskiego = „bez godziny”; 13:00 i 15:00 mają godzinę
  const list = [op(at('09:00'), 'BUY', 4, 50), op(at('10:00'), 'SELL', 8, 50), opening, op(at('13:00'), 'SPLIT', 2, 0), op(at('15:00'), 'BUY', 4, 50), op(at('12:00'), 'SELL', 1, 50)]
  const order = (l: Tx[]) => sortTx(l.slice()).map(t => `${t.date.slice(11, 16)} ${t.type}${t.source === 'opening' ? '*' : ''}`)
  // przed wpisem: zakup z godziną, potem sprzedaż bez godziny; po wpisie: sprzedaż z 12:00 UTC (bez godziny) na koniec dnia
  expect(order(list)).toEqual(['09:00 BUY', '10:00 SELL', '12:00 BUY*', '13:00 SPLIT', '15:00 BUY', '12:00 SELL'])
  // bez wpisu bilansu reguła jak dotąd: obie sprzedaże bez godziny po operacjach z godziną
  expect(order(list.filter(t => t !== opening))).toEqual(['09:00 BUY', '13:00 SPLIT', '15:00 BUY', '10:00 SELL', '12:00 SELL'])
})

for (const [name, report] of [['12:00:00 UTC', '2025-06-10T12:00:00.000Z'], ['południe czasu polskiego', '2025-06-10T10:00:00.000Z']] as const)
  it(`raport z ${name}: podziały i sprzedaż wcześniej tego dnia nie mnożą wpisu bilansu`, async () => {
    // rano: zakup 4, dwa podziały 1:2, sprzedaż 8; raport pokazuje 172 szt. (40 → 44 → 176 → 168, potem zakup 4)
    await db.tx.bulkAdd([op('2025-06-10T05:06:00.000Z', 'BUY', 4, 50), op('2025-06-10T05:47:00.000Z', 'SPLIT', 2, 0), op('2025-06-10T05:52:00.000Z', 'SPLIT', 2, 0),
      op('2025-06-10T06:57:00.000Z', 'SELL', 8, 50), op('2025-06-10T07:37:00.000Z', 'BUY', 4, 50)])
    await db.snapshots.put(snap(report, 172, 50)); await createOpening(['P|9']); await syncOpenings()
    expect(await state()).toEqual([172, 0, 0])
  })

it('historia zaczyna się od podziału i sprzedaży bez godziny: wpis sprzed pierwszej operacji zostaje przed nimi', async () => {
  // plik bez godzin (południe czasu polskiego): podział 1:2 i sprzedaż 10 tego samego dnia; raport po miesiącu pokazuje 30 szt.
  await db.tx.bulkAdd([op('2025-06-10T10:00:00.000Z', 'SPLIT', 2, 0), op('2025-06-10T10:00:00.000Z', 'SELL', 10, 50)])
  await db.snapshots.put(snap('2025-07-10T15:00:00.000Z', 30, 50)); await createOpening(['P|9']); await syncOpenings()
  expect(await state()).toEqual([30, 0, 0])
})

it('bilans ustalony w jednym uzgodnieniu: sprzedaż bez godziny i zakup z godziną w dniu raportu', async () => {
  // raport 16:00 czasu polskiego pokazuje 40 szt.; tego dnia sprzedaż 8 bez godziny (południe) i zakup 4 o 15:00
  await db.tx.bulkAdd([op('2025-06-10T13:00:00.000Z', 'BUY', 4, 50), op('2025-06-10T10:00:00.000Z', 'SELL', 8, 50)])
  await db.snapshots.put(snap('2025-06-10T14:00:00.000Z', 40, 50)); await createOpening(['P|9'])
  expect(await state()).toEqual([40, 0, 0])
  // wpis leży przed najwcześniejszą operacją dnia, a kolejne uzgodnienie niczego nie zmienia
  const row = (await db.tx.toArray()).find(t => t.source === 'opening' && t.type === 'BUY')!
  expect([row.quantity, row.date < '2025-06-10T12:00:00.000Z']).toEqual([44, true])
  const was = JSON.stringify(await db.tx.toArray()); await syncOpenings(); expect(JSON.stringify(await db.tx.toArray())).toBe(was)
})
