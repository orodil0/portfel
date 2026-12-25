/** Podział akcji a bilans otwarcia: wpis bilansu leży PRZED podziałem, więc jego liczba sztuk jest w jednostkach sprzed podziału. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db } = await import('../src/db')
const { buildModel, readModelData, syncOpenings, createOpening } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const { partId } = await import('../src/core/symbolSplit')
const { openingChanges, SPLIT_CHECK } = await import('../src/core/opening')
import type { SymbolSplit } from '../src/core/symbolSplit'
import type { Tx } from '../src/core/types'

const A = 'IE0000000001', B = 'DE0000000002', P = partId('ABC', B)
let n = 0
const op = (date: string, type: Tx['type'], q: number, price: number, isin?: string): Tx =>
  ({ account: 'P|9', date: `${date}T12:00:00.000Z`, type, symbol: 'ABC', name: 'ABC', quantity: q, price, currency: 'PLN', fee: 0, amount: 0, source: 'csv', extId: `t:${++n}`, ...(isin ? { isin } : {}) })
const snap = (day: string, a: [number, number] | null, b: [number, number] | null) => ({ account: 'P|9', broker: 'P', number: '9', asOf: `${day}T12:00:00.000Z`, cash: 0, cashCurrency: 'PLN', positions: [
  ...(a ? [{ symbol: 'ABC', quantity: a[0], value: a[0] * 300, valueCurrency: 'PLN', cost: a[0] * a[1], isin: A }] : []),
  ...(b ? [{ symbol: 'ABC', quantity: b[0], value: b[0] * 50, valueCurrency: 'PLN', cost: b[0] * b[1], isin: B }] : [])] }) as any
const decision = (): SymbolSplit => ({ symbol: 'ABC', parts: [{ id: P, name: 'ABC drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-12-25T08:00:00.000Z' })
const model = async () => buildModel(db, await readModelData())
const held = async () => (await model()).holdings.map(h => [h.symbol, h.quantity, Math.round(h.cost)]).sort()
const tax = async (y: number) => { const p = (await model()).engine.pit38(y); return [Math.round(p.income), p.uncosted] }
const openings = async () => (await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => [t.extId, t.quantity, Math.round(t.price * 100) / 100]).sort()

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); n = 0; await db.accounts.put({ key: 'P|9', broker: 'P', number: '9', label: 'P|9', wrapper: 'Zwykły' } as any) })

it('bilans przed sprzedażą i podziałem: liczba sztuk wpisu w jednostkach sprzed podziału, stan po historii równy raportowi', async () => {
  // prawdziwa historia: 10 szt., sprzedaż 5, podział 1:2 → 10 szt. w raporcie
  const tx = [op('2025-01-10', 'SELL', 5, 100), op('2025-03-10', 'SPLIT', 2, 0)]
  const c = openingChanges(snap('2025-06-10', [10, 50], null), tx, true)
  expect(c.add.filter(t => t.type === 'BUY').map(t => [t.quantity, t.date < tx[0]!.date])).toEqual([[10, true]])
  await db.tx.bulkAdd(tx); await db.snapshots.put(snap('2025-06-10', [10, 50], null))
  await createOpening(['P|9']); await syncOpenings()
  expect((await held()).map(h => h.slice(0, 2))).toEqual([['ABC', 10]])
  expect((await tax(2025))[1]).toBe(0)
  // kolejne uzgodnienie niczego nie zmienia
  const before = JSON.stringify(await openings()); await syncOpenings()
  expect(JSON.stringify(await openings())).toBe(before)
})

it('podział po raporcie nie zmienia bilansu, podział przed wpisem bilansu też nie', async () => {
  const s = snap('2025-06-10', [10, 50], null)
  expect(openingChanges(s, [op('2025-08-10', 'SPLIT', 2, 0)], true).add.find(t => t.type === 'BUY')!.quantity).toBe(10)
  // bilans z datą raportu (bez sprzedaży bez pokrycia): wcześniejszy podział go nie dotyczy
  const c = openingChanges(s, [op('2025-01-10', 'BUY', 2, 100), op('2025-03-10', 'SPLIT', 2, 0)], true)
  expect(c.add.filter(t => t.type === 'BUY').map(t => [t.quantity, t.date])).toEqual([[6, s.asOf]])
})

const sold = async (sync: boolean) => {
  // bilans 50 szt.: 20 pierwszego waloru po 200 zł i 30 drugiego po 40 zł; drugi: podział 1:2, potem sprzedaż 60 szt. po 30 zł
  await db.snapshots.put(snap('2025-01-10', [20, 200], [30, 40])); await createOpening(['P|9'])
  await db.tx.bulkAdd([op('2025-03-10', 'SPLIT', 2, 0, B), op('2025-04-10', 'SELL', 60, 30, B)])
  await db.snapshots.put(snap('2025-06-10', [20, 200], null)); if (sync) await syncOpenings()
  const pre = await previewSymbolSplit('ABC', decision())
  await saveSymbolSplit('ABC', decision(), pre.print); await syncOpenings()
  return pre
}

it('rozdział walorów: drugi walor po podziale 1:2 sprzedany w całości dostaje z bilansu sztuki sprzed podziału', async () => {
  const pre = await sold(false)
  expect(await openings()).toEqual([['opening:P|9:ABC', 20, 200], [`opening:P|9:${P}`, 30, 40]])
  expect(await held()).toEqual([['ABC', 20, 4000]])
  expect(await tax(2025)).toEqual([600, 0]) // 60 × 30 − 30 × 40
  expect(pre.openingsToCheck).toBe(0)
})

it('wspólny wpis zniekształcony przed rozdziałem (podział akcji objął oba walory): sztuki poprawne, koszt do sprawdzenia', async () => {
  // przed rozdziałem uzgodnienie z raportem policzyło podział dla obu walorów i zmieniło liczbę sztuk wspólnego wpisu
  const pre = await sold(true)
  expect(await openings()).toEqual([['opening:P|9:ABC', 20, 200], [`opening:P|9:${P}`, 30, 104]])
  expect(await held()).toEqual([['ABC', 20, 4000]])
  expect((await tax(2025))[1]).toBe(0)
  expect(pre.openingsToCheck).toBe(1)
})

// prawda w testach kosztu: 10 szt. po 100 zł, sprzedaż 5 po 120, podział 1:2, raport 10 szt. po 50 zł → dochód 100, koszt pozostałych 500
const R = () => snap('2025-06-10', [10, 50], null)
const truth = async () => expect([await held(), await tax(2025)]).toEqual([[['ABC', 10, 500]], [100, 0]])

it('koszt: bilans utworzony z raportu przed wczytaniem historii ze sprzedażą i podziałem dostaje cenę sztuki sprzed podziału', async () => {
  await db.snapshots.put(R()); await createOpening(['P|9'])
  await db.tx.bulkAdd([op('2025-01-10', 'SELL', 5, 120), op('2025-03-10', 'SPLIT', 2, 0)]); await syncOpenings()
  expect((await openings()).map(o => o.slice(1))).toEqual([[10, 100]]); await truth()
  const was = JSON.stringify(await db.tx.toArray()); await syncOpenings(); expect(JSON.stringify(await db.tx.toArray())).toBe(was)
})

it('koszt: podział potwierdzony po utworzeniu bilansu przelicza cenę, a jego usunięcie ją przywraca', async () => {
  await db.tx.add(op('2025-01-10', 'SELL', 5, 120)); await db.snapshots.put(R()); await createOpening(['P|9']); await syncOpenings()
  expect((await openings()).map(o => o.slice(1))).toEqual([[15, 50]])
  const id = await db.tx.add(op('2025-03-10', 'SPLIT', 2, 0)); await syncOpenings()
  expect((await openings()).map(o => o.slice(1))).toEqual([[10, 100]]); await truth()
  await db.tx.delete(id); await syncOpenings()
  expect((await openings()).map(o => o.slice(1))).toEqual([[15, 50]])
})

it('koszt: cena wpisana ręcznie zostaje, a wpis ze zmienioną przez podział liczbą sztuk dostaje dopisek do sprawdzenia (raz)', async () => {
  await db.tx.add(op('2025-01-10', 'SELL', 5, 120)); await db.snapshots.put(R()); await createOpening(['P|9']); await syncOpenings()
  const row = (await db.tx.toArray()).find(t => t.source === 'opening' && t.type === 'BUY')!
  await db.tx.update(row.id!, { price: 77, handEdited: true })
  await db.tx.add(op('2025-03-10', 'SPLIT', 2, 0)); await syncOpenings(); await syncOpenings()
  const now = (await db.tx.get(row.id!))!
  expect([now.quantity, now.price]).toEqual([10, 77])
  expect(now.note!.split(SPLIT_CHECK).length).toBe(2)
})
