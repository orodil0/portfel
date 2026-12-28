import 'fake-indexeddb/auto'
/** #301: koszt, data i cena z raportu przy rozdziale i cofnięciu na rachunku znanym tylko z raportu. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'

declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const { db, getMeta, exportAll } = await import('../src/db')
const { restoreBackup } = await import('../src/restore')
const { buildModel, readModelData } = await import('../src/model')
const { confirmCosts, previewSymbolSplit, saveSymbolSplit, SplitChanged } = await import('../src/symbolSplits')
const { costsToCheck } = await import('../src/core/symbolSplit')
const { checkBackup } = await import('../src/core/backup')

const A = 'DE0000000001', B = 'DE0000000002', ID = `ABC~${B}`, K = 'X|1§ABC', KB = `X|1§${ID}`
const DEC = { symbol: 'ABC', parts: [{ id: ID, name: 'Drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' }
const pos = (isin: string, value: number, cost: number | null) => ({ symbol: 'ABC', isin, name: 'ABC', quantity: 1, price: value, currency: 'PLN', value, valueCurrency: 'PLN', cost })
const account = (key: string, positions: ReturnType<typeof pos>[]) => Promise.all([
  db.accounts.put({ key, broker: key[0]!, number: key.slice(2), label: key, wrapper: 'Zwykły' }),
  db.snapshots.put({ account: key, broker: key[0]!, number: key.slice(2), asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions })])
const meta = (key: string, value: unknown) => db.meta.put({ key, value })
const holdings = async () => (await buildModel(db, await readModelData())).holdings.map(h => [h.account, h.symbol, h.costUnknown ? null : h.cost] as const).sort()
const save = async (next: typeof DEC | null) => { const e = await previewSymbolSplit('ABC', next); await saveSymbolSplit('ABC', next, e.print); return e }
const costs = () => getMeta<Record<string, number>>('reportCosts', {})
/** Po zapisie pozycje są dokładnie takie, jak zapowiadał podgląd. */
const undo = async () => {
  const e = await save(null)
  expect((await holdings()).map(([a, s, c]) => [a, s, c])).toEqual(e.holdings.after.map(r => [r.account, r.symbol, r.cost]).sort())
  return e
}
beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

type Row = [name: string, first: number | null, second: number | null, typed: Record<string, number>, merged: number | null]
const TABLE: Row[] = [
  ['180 z raportu, 70 ręcznie', 180, null, { [KB]: 70 }, 250],
  ['nieznany, 70 ręcznie', null, null, { [KB]: 70 }, null],
  ['180 i 70 ręcznie', null, null, { [K]: 180, [KB]: 70 }, 250],
  ['180 z raportu, 0 ręcznie', 180, null, { [KB]: 0 }, 180],
  ['180 i 70 z raportu', 180, 70, {}, 250]]
for (const [name, first, second, typed, merged] of TABLE) for (const reverse of [false, true]) it(`cofnięcie: ${name}${reverse ? ', odwrotna kolejność w raporcie' : ''}`, async () => {
  const ps = [pos(A, 200, first), pos(B, 100, second)]
  await account('X|1', reverse ? ps.reverse() : ps)
  await save(DEC); await meta('reportCosts', typed)
  await undo()
  expect(await holdings()).toEqual([['X|1', 'ABC', merged]])
  expect(await costs()).toEqual(merged !== null && Object.keys(typed).length ? { [K]: merged } : {})
  // ponowny rozdział: suma nie trafia do żadnego z walorów
  await save(DEC)
  expect(await holdings()).toEqual([['X|1', 'ABC', first], ['X|1', ID, second]])
})

it('tylko drugi papier na rachunku: koszt idzie za nim jak dotąd', async () => {
  await account('X|1', [pos(B, 100, null)])
  await save(DEC); await meta('reportCosts', { [KB]: 70 }); await undo()
  expect([await holdings(), await costs()]).toEqual([[['X|1', 'ABC', 70]], { [K]: 70 }])
})

for (const first of [null, 180]) it(`koszt całej pozycji sprzed rozdziału jest odłożony i wraca (raport A: ${first})`, async () => {
  await account('X|1', [pos(A, 200, first), pos(B, 100, null)]); await meta('reportCosts', { [K]: 250 })
  const e = await save(DEC)
  expect(e.settings.map(c => [c.note, c.value])).toEqual([['stash', 250]])
  expect(await holdings()).toEqual([['X|1', 'ABC', first], ['X|1', ID, null]])
  expect(await costs()).toEqual({})
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  await db.meta.clear(); await restoreBackup(copy)
  await undo()
  expect([await holdings(), await costs()]).toEqual([[['X|1', 'ABC', 250]], { [K]: 250 }])
})

it('wpisane po rozdziale koszty części wygrywają z odłożoną kwotą', async () => {
  await account('X|1', [pos(A, 200, null), pos(B, 100, null)]); await meta('reportCosts', { [K]: 250 })
  await save(DEC); await meta('reportCosts', { [KB]: 60 })
  const e = await undo()
  expect(await holdings()).toEqual([['X|1', 'ABC', null]])
  expect(e.settings.map(c => c.note)).toContain('unknown')
})

it('drugi rachunek z samym drugim papierem zachowuje swój koszt', async () => {
  await account('X|1', [pos(A, 200, 180), pos(B, 100, null)]); await account('Y|9', [pos(B, 100, null)])
  await save(DEC); await meta('reportCosts', { [KB]: 70, [`Y|9§${ID}`]: 60 }); await undo()
  expect(await holdings()).toEqual([['X|1', 'ABC', 250], ['Y|9', 'ABC', 60]])
})

it('data: najwcześniejsza, gdy znane obie; cena dla rachunku nie przechodzi na pozycję z dwoma papierami', async () => {
  await account('X|1', [pos(A, 200, 180), pos(B, 100, 70)]); await save(DEC)
  await meta('reportDates', { [K]: '2021-05-05', [KB]: '2020-01-01' })
  await meta('accountPrices', { [KB]: { price: 150, currency: 'PLN', asOf: '2026-03-20' } })
  await undo()
  expect([await getMeta('reportDates', {}), await getMeta('accountPrices', {})]).toEqual([{ [K]: '2020-01-01' }, {}])
  await db.meta.clear(); await db.accounts.clear(); await db.snapshots.clear()
  await account('X|1', [pos(A, 200, 180), pos(B, 100, 70)]); await save(DEC); await meta('reportDates', { [KB]: '2020-01-01' }); await undo()
  expect(await getMeta('reportDates', {})).toEqual({})
})

it('zmiana kosztu po podglądzie – nic nie zapisano', async () => {
  await account('X|1', [pos(A, 200, 180), pos(B, 100, null)]); await save(DEC); await meta('reportCosts', { [KB]: 70 })
  const e = await previewSymbolSplit('ABC', null)
  await meta('reportCosts', { [KB]: 71 })
  await expect(saveSymbolSplit('ABC', null, e.print)).rejects.toBeInstanceOf(SplitChanged)
  expect([await costs(), await getMeta('symbolSplits', null)]).toMatchObject([{ [KB]: 71 }, { ABC: {} }])
})

it('rozdział sprzed poprawki z kosztem przy symbolu prosi o sprawdzenie; potwierdzenie niczego nie zmienia; stara kopia się wczytuje', async () => {
  await account('X|1', [pos(A, 200, null), pos(B, 100, null)]); await meta('symbolSplits', { ABC: DEC }); await meta('reportCosts', { [K]: 250 })
  const check = async () => costsToCheck((await getMeta<any>('symbolSplits', {})).ABC, await db.snapshots.toArray(), await costs(), {})
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  expect(checkBackup(copy).splits).toBe(true)
  await restoreBackup(copy)
  expect(await check()).toEqual(['X|1'])
  // poprawka decyzji nie potwierdza kosztu sama
  await save({ ...DEC, parts: [{ ...DEC.parts[0]!, name: 'Inna' }] })
  expect(await check()).toEqual(['X|1'])
  await confirmCosts('ABC')
  expect([await check(), await costs()]).toEqual([[], { [K]: 250 }])
  // rozdział zapisany po poprawce nie pyta o koszt wpisany później dla waloru przy symbolu
  await db.meta.delete('symbolSplits'); await db.meta.delete('reportCosts'); await save(DEC); await meta('reportCosts', { [K]: 180 })
  expect(await check()).toEqual([])
})

it('trzy ISIN, wydzielony jeden: przy cofnięciu sumują się oba walory pozycji', async () => {
  await account('X|1', [pos(A, 200, null), pos('FR0000000003', 50, null), pos(B, 100, null)])
  await save(DEC); await meta('reportCosts', { [K]: 200, [KB]: 70 }); await undo()
  expect(await holdings()).toEqual([['X|1', 'ABC', 270]])
})

it('rachunek ręczny, odpowiedź „osobny papier”: jego koszt zostaje pod oznaczeniem, pozycja przy symbolu bez zmian', async () => {
  await account('X|1', [{ ...pos(A, 200, 180) }, { ...pos(B, 100, null), symbol: ID }])
  await db.accounts.update('X|1', { manual: true }); await db.snapshots.update('X|1', { manual: true })
  await meta('symbolSplits', { ABC: DEC }); await meta('reportCosts', { [KB]: 70 })
  const e = await previewSymbolSplit('ABC', null)
  const choices = { [e.uncertain[0]!.key]: 'own' as const }
  await saveSymbolSplit('ABC', null, (await previewSymbolSplit('ABC', null, choices)).print, choices)
  expect([await holdings(), await costs()]).toEqual([[['X|1', 'ABC', 180], ['X|1', ID, 70]], { [KB]: 70 }])
})

it('poprawka decyzji zmienia skład obu walorów: koszty dawnego składu przestają obowiązywać', async () => {
  const C = 'FR0000000003'
  await account('X|1', [pos(A, 200, null), pos(B, 100, null), pos(C, 50, null)])
  await save({ ...DEC, parts: [{ ...DEC.parts[0]!, isins: [B, C] }] }); await meta('reportCosts', { [K]: 180, [KB]: 90 })
  const e = await save(DEC)
  expect(e.settings.map(c => c.value).sort()).toEqual([180, 90].sort())
  expect([await holdings(), await costs()]).toEqual([[['X|1', 'ABC', null], ['X|1', ID, null]], {}])
})
