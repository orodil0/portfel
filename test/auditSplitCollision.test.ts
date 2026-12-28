import 'fake-indexeddb/auto'
/** #295: symbol z pliku taki sam jak oznaczenie wydzielonego waloru. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'

declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const trial = vi.hoisted(() => ({ fail: false }))
vi.mock('../src/model', async load => {
  const real = await load<typeof import('../src/model')>()
  return { ...real, buildModel: async (...a: Parameters<typeof real.buildModel>) => { const m = await real.buildModel(...a); if (trial.fail) throw new Error('próba przerwana'); return m } }
})
const { importFile } = await import('../src/importer')
const { db, exportAll, getMeta } = await import('../src/db')
const { buildModel, readModelData } = await import('../src/model')
const { freePartId, previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const { collisions, opKey, partId } = await import('../src/core/symbolSplit')
const { checkBackup } = await import('../src/core/backup')
const { feedIdOf } = await import('../src/feedData')

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const L = (d: string, s: string, c: number, r = '1', b = 'X') => `2026-03-${d};${b};${r};BUY;${s};1;${c};PLN;;\n`
const imp = (n: string, t: string) => importFile(new File([H + t], n, { type: 'text/csv' }))
const A = L('05', 'ALFA', 10) + L('06', 'ALFA', 20)
const holdings = async () => (await buildModel(db, await readModelData())).holdings.map(x => [x.account, x.symbol, x.quantity, x.cost])
const raw = async () => (await db.tx.toArray()).map(t => [t.account, t.date.slice(5, 10), t.symbol]).sort()
const decision = async (id: string) => {
  const t = (await db.tx.toArray()).find(t => t.symbol === 'ALFA' && t.date.includes('03-06'))!
  return { symbol: 'ALFA', parts: [{ id, name: 'Druga', isins: [] }], accounts: { [t.account]: '' }, ops: { [opKey(t)]: id }, at: '2026-12-26T08:00:00.000Z' }
}
const save = async (next: any) => { const e = await previewSymbolSplit('ALFA', next); await saveSymbolSplit('ALFA', next, e.print); return e }
/** Kolizja sprzed poprawki: decyzja zapisana mimo niezależnego papieru o tym samym oznaczeniu. */
const legacy = async (id: string) => db.meta.put({ key: 'symbolSplits', value: { ALFA: await decision(id) } })
beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

it('nowy rozdział omija zajęte oznaczenie, a zapis z zajętym jest odrzucany', async () => {
  await imp('a.csv', A + L('07', 'ALFA~2', 90))
  await expect(previewSymbolSplit('ALFA', await decision('ALFA~2'))).rejects.toThrow('już zajęte')
  expect(await freePartId('ALFA', '2')).toBe('ALFA~2-2')
  await db.prices.put({ symbol: 'ALFA~3', price: 1, currency: 'PLN', asOf: '2026-03-01', source: 'ręcznie' })
  await db.meta.put({ key: 'accountPrices', value: { 'X|1§ALFA~4': { price: 1, currency: 'PLN', asOf: 'x' } } })
  expect([await freePartId('ALFA', '3'), await freePartId('ALFA', '4'), await freePartId('ALFA', '5')]).toEqual(['ALFA~3-2', 'ALFA~4-2', 'ALFA~5'])
})

for (const [name, b] of [['ta sama instytucja', 'X'], ['inna instytucja', 'Y']] as const) it(`import z symbolem równym oznaczeniu waloru niczego nie zapisuje (${name})`, async () => {
  await imp('a.csv', A); await save(await decision('ALFA~2'))
  const before = await raw()
  await expect(imp('b.csv', L('07', 'ALFA~2', 90, '9', b))).rejects.toThrow('taki sam jak wewnętrzne oznaczenie')
  expect([await raw(), await db.issues.count()]).toEqual([before, 0])
})

for (const id of ['ALFA~2', partId('ALFA', 'DE0000000002')]) for (const other of ['1', '9']) it(`cofnięcie rozdziału z istniejącą kolizją zostawia dane z plików bez zmian (${id}, rachunek ${other})`, async () => {
  await imp('a.csv', A); await imp('b.csv', L('07', id, 90, other, other === '1' ? 'X' : 'Y'))
  await db.prices.put({ symbol: id, price: 95, currency: 'PLN', asOf: '2026-03-10', source: 'ręcznie' })
  await db.meta.put({ key: 'classOverrides', value: { [id]: { sector: 'x' } } })
  const before = { tx: await raw(), holdings: await holdings() }
  await legacy(id)
  const m = await buildModel(db, await readModelData())
  expect(collisions(m.tx.length ? await db.tx.toArray() : [], [], new Set(), m.splits).map(c => c.id)).toEqual([id])
  const b = JSON.parse(JSON.stringify(await exportAll()))
  expect(checkBackup(b).warnings.join()).toContain(id)
  const e = await previewSymbolSplit('ALFA', null)
  expect(e.droppedPrices).toBe(0)
  await saveSymbolSplit('ALFA', null, e.print)
  expect({ tx: await raw(), holdings: await holdings() }).toEqual(before)
  expect([await db.prices.get(id), await getMeta('classOverrides', {})]).toMatchObject([{ price: 95 }, { [id]: { sector: 'x' } }])
})

it('raport stanu z takim symbolem zostaje, a ręczny wpis pod walorem wraca pod symbol z pliku', async () => {
  await imp('a.csv', A)
  await db.accounts.put({ key: 'R|1', broker: 'R', number: '1', label: 'R', wrapper: 'Zwykły' })
  await save(await decision('ALFA~2'))
  await db.tx.add({ account: 'X|1', date: '2026-03-08T12:00:00.000Z', type: 'BUY', symbol: 'ALFA~2', name: 'x', quantity: 1, price: 30, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })
  const pos = { symbol: 'ALFA~2', name: 'ALFA~2', quantity: 1, price: 90, currency: 'PLN', value: 90, valueCurrency: 'PLN', cost: 90 }
  await db.snapshots.put({ account: 'R|1', broker: 'R', number: '1', asOf: '2026-03-09T12:00:00.000Z', positions: [pos] })
  await save(null)
  expect((await db.tx.toArray()).map(t => t.symbol)).toEqual(['ALFA', 'ALFA', 'ALFA'])
  expect((await db.snapshots.get('R|1'))!.positions[0]!.symbol).toBe('ALFA~2')
})

it('bez rozdziału symbol ze znakiem „~” jest zwykłym symbolem, także w notowaniach', async () => {
  await db.meta.put({ key: 'feedIndex', value: { updated: '2026-12-24', items: [{ id: 'ALFA~2.WA', label: 'ALFA~2' }] } })
  await buildModel(db, await readModelData())
  expect(await feedIdOf('ALFA~2')).toBe('ALFA~2.WA')
})

it('po cofnięciu rozdziału w starszej wersji (symbol z pliku już zmieniony): „Cofnij import” i ponowne wczytanie przywracają papier', async () => {
  const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
  await imp('a.csv', A); await imp('b.csv', L('07', 'ALFA~2', 90))
  const before = await raw()
  await db.tx.filter(t => t.symbol === 'ALFA~2').modify({ symbol: 'ALFA' })
  const e = (await importJournal()).find(x => x.file === 'b.csv')!
  await undoImport(e.id, (await previewImportUndo(e.id))!.print)
  expect(await raw()).toEqual(before.filter(t => t[2] !== 'ALFA~2'))
  await imp('b.csv', L('07', 'ALFA~2', 90))
  expect(await raw()).toEqual(before)
})

for (const fail of [false, true]) it(`próba przywrócenia kopii bez rozdziałów nie zmienia rozpoznawania waloru ani notowań (${fail ? 'przerwana błędem' : 'udana'})`, async () => {
  const { trialRestore } = await import('../src/restore')
  const { isPartId } = await import('../src/core/paperId')
  await db.meta.put({ key: 'feedIndex', value: { updated: '2026-12-25', items: [{ id: 'ALFB.WA', label: 'ALFB' }] } })
  await imp('a.csv', A)
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  const next = await decision('ALFA~2')
  Object.assign(next.parts[0]!, { quote: 'ALFB' })
  await save(next)
  await buildModel(db, await readModelData())
  const state = async () => [isPartId('ALFA~2'), await feedIdOf('ALFA~2')]
  expect(await state()).toEqual([true, 'ALFB.WA'])
  trial.fail = fail
  if (fail) await expect(trialRestore(copy)).rejects.toThrow('próba przerwana')
  else await trialRestore(copy)
  trial.fail = false
  expect(await state()).toEqual([true, 'ALFB.WA'])
})
