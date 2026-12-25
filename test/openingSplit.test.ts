/** Podział akcji a bilans otwarcia: wpis bilansu leży PRZED podziałem, więc jego liczba sztuk jest w jednostkach sprzed podziału. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db, exportAll } = await import('../src/db')
const { restoreBackup } = await import('../src/restore')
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

it('koszt bez zgadywania: średni koszt z nowego raportu nie zmienia ceny wpisu, z podziałem ani bez', async () => {
  // bez podziału: bilans 10 po 100, dokupione 40 po 37,50 → raport ze średnią 50 zł
  await db.snapshots.put(snap('2025-01-10', [10, 100], null)); await createOpening(['P|9'])
  await db.tx.add(op('2025-03-10', 'BUY', 40, 37.5)); await db.snapshots.put(snap('2025-06-10', [50, 50], null)); await syncOpenings()
  expect(await held()).toEqual([['ABC', 50, 2500]])
  // z podziałem po raporcie bilansu: 10 po 100, podział 1:2, dokupione 20 po 150 → raport ze średnią 100 zł
  await db.tx.clear(); await db.snapshots.clear()
  await db.snapshots.put(snap('2025-01-10', [10, 100], null)); await createOpening(['P|9'])
  await db.tx.bulkAdd([op('2025-02-10', 'SPLIT', 2, 0), op('2025-03-10', 'BUY', 20, 150)]); await db.snapshots.put(snap('2025-06-10', [40, 100], null)); await syncOpenings()
  expect(await held()).toEqual([['ABC', 40, 4000]])
})

it('wpis sprzed pola `priced`: zwykły bilans liczy podziały od swojej daty, bilans „przed sprzedażą” tylko przy cenie z bieżącego raportu', async () => {
  const row = (date: string, price: number, note: string): Tx => ({ ...op('2025-01-01', 'BUY', 15, price), date, source: 'opening', extId: 'opening:P|9:ABC', note })
  const tx = [op('2025-01-10', 'SELL', 5, 120), op('2025-03-10', 'SPLIT', 2, 0)]
  const ch = (r: Tx) => openingChanges(R(), [...tx, { ...r, id: 9 }], false).update[0]?.changes
  // zwykły bilans z datą raportu: data idzie przed sprzedaż, cena 50 zł z raportu → 100 zł, podstawa zapisana
  expect(ch(row('2025-06-10T12:00:00.000Z', 50, 'bilans otwarcia z raportu'))).toMatchObject({ quantity: 10, price: 100, priced: { unit: 50, asOf: '2025-06-10T12:00:00.000Z' } })
  // bilans przed sprzedażą z ceną równą cenie z raportu
  expect(ch(row('2025-01-10T11:59:59.000Z', 50, 'bilans otwarcia – historia zaczyna się od sprzedaży bez zakupu: DO POTWIERDZENIA'))).toMatchObject({ quantity: 10, price: 100 })
  // … i z inną ceną: cena zostaje, dopisek
  const other = ch(row('2025-01-10T11:59:59.000Z', 60, 'bilans otwarcia – historia zaczyna się od sprzedaży bez zakupu: DO POTWIERDZENIA'))!
  expect([other.quantity, other.price, other.note!.includes(SPLIT_CHECK)]).toEqual([10, undefined, true])
})

it('cena zmieniona przez użytkownika bez znacznika ręcznej zmiany też zostaje', async () => {
  await db.tx.add(op('2025-01-10', 'SELL', 5, 120)); await db.snapshots.put(R()); await createOpening(['P|9']); await syncOpenings()
  const row = (await db.tx.toArray()).find(t => t.source === 'opening' && t.type === 'BUY')!
  await db.tx.update(row.id!, { price: 150 }); await syncOpenings()
  expect((await db.tx.get(row.id!))!.price).toBe(150)
  await db.tx.add(op('2025-03-10', 'SPLIT', 2, 0)); await syncOpenings()
  const now = (await db.tx.get(row.id!))!
  expect([now.quantity, now.price, now.note!.includes(SPLIT_CHECK)]).toEqual([10, 150, true])
})

it('podstawa ceny przechodzi przez kopię zapasową', async () => {
  await db.snapshots.put(R()); await createOpening(['P|9'])
  const rows = async () => (await db.tx.toArray()).filter(t => t.source === 'opening').map(t => [t.extId, t.priced])
  const was = await rows(), copy = JSON.parse(JSON.stringify(await exportAll()))
  expect(was[0]![1]).toEqual({ unit: 50, asOf: '2025-06-10T12:00:00.000Z' })
  await db.tx.clear(); await restoreBackup(copy)
  expect(await rows()).toEqual(was)
})

it('podstawa ceny przechodzi przez rozdział walorów i jego cofnięcie', async () => {
  await db.snapshots.put(snap('2025-06-10', [20, 200], [30, 40])); await createOpening(['P|9'])
  const basis = async () => (await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => [t.extId, t.price, t.priced?.unit]).sort()
  expect(await basis()).toEqual([['opening:P|9:ABC', 104, 104]])
  const pre = await previewSymbolSplit('ABC', decision()); await saveSymbolSplit('ABC', decision(), pre.print); await syncOpenings()
  expect(await basis()).toEqual([['opening:P|9:ABC', 200, 200], [`opening:P|9:${P}`, 40, 40]])
  const undo = await previewSymbolSplit('ABC', null); await saveSymbolSplit('ABC', null, undo.print); await syncOpenings()
  expect(await basis()).toEqual([['opening:P|9:ABC', 104, 104]])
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
