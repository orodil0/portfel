import 'fake-indexeddb/auto'
/** #298 i #295: cofnięcie rozdziału zapisuje tylko to, co pokazał podgląd, i pyta o wpisy z rozdziału sprzed znacznika. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'

declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const { importFile } = await import('../src/importer')
const { db, exportAll, getMeta } = await import('../src/db')
const { restoreBackup } = await import('../src/restore')
const { previewSymbolSplit, saveSymbolSplit, SplitChanged } = await import('../src/symbolSplits')
const { opKey } = await import('../src/core/symbolSplit')
const { checkBackup } = await import('../src/core/backup')

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const L = (d: string, s: string, c: number) => `2026-03-${d};X;1;BUY;${s};1;${c};PLN;;\n`
const setupFile = () => importFile(new File([H + L('05', 'ALFA', 10) + L('06', 'ALFA', 20)], 'a.csv', { type: 'text/csv' }))
const decision = async (id = 'ALFA~2') => {
  const t = (await db.tx.toArray()).find(t => t.symbol === 'ALFA' && t.date.includes('03-06'))!
  return { symbol: 'ALFA', parts: [{ id, name: 'Druga', isins: [] }], accounts: { [t.account]: '' }, ops: { [opKey(t)]: id }, at: '2026-12-26T08:00:00.000Z' }
}
const save = async (next: any) => { const e = await previewSymbolSplit('ALFA', next); await saveSymbolSplit('ALFA', next, e.print); return e }
const setup = async () => { await setupFile(); await save(await decision()) }
/** Rozdział zapisany przed znacznikiem `free`. */
const legacy = async () => db.meta.put({ key: 'symbolSplits', value: { ALFA: await decision() } })
const price = (symbol: string, p: number) => db.prices.put({ symbol, price: p, currency: 'PLN', asOf: '2026-03-10', source: 'ręcznie' })
const meta = (key: string, value: unknown) => db.meta.put({ key, value })
const pin = (price: number) => ({ price, currency: 'PLN', asOf: '2026-03-10' })
const manual = (account = 'Y|9', day = '04') => db.tx.add({ account, date: `2026-03-${day}T12:00:00.000Z`, type: 'BUY', symbol: 'ALFA~2', name: 'ALFA~2', quantity: 1, price: 90, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })
const account = (manualAccount = false) => db.accounts.put({ key: 'Y|9', broker: 'Y', number: '9', label: 'Y', wrapper: 'Zwykły', ...(manualAccount ? { manual: true } : {}) })
const dump = async () => { const { exportedAt: _e, ...rest } = await exportAll() as any; return JSON.parse(JSON.stringify(rest)) }
beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

const CHANGES: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
  ['nowa cena waloru', async () => {}, () => price('ALFA~2', 95)],
  ['zmiana ceny waloru', () => price('ALFA~2', 95), () => price('ALFA~2', 96)],
  ['nowa klasyfikacja', async () => {}, () => meta('classOverrides', { 'ALFA~2': { sector: 'x' } })],
  ['zmiana ceny dla rachunku', () => meta('accountPrices', { 'X|1§ALFA~2': pin(1) }), () => meta('accountPrices', { 'X|1§ALFA~2': pin(2) })],
  ['cena pod symbolem docelowym', () => meta('accountPrices', { 'X|1§ALFA~2': pin(1) }), () => meta('accountPrices', { 'X|1§ALFA~2': pin(1), 'X|1§ALFA': pin(3) })]]
for (const [name, first, then] of CHANGES) it(`#298: ${name} po podglądzie – nic nie zapisano, odświeżony podgląd przechodzi`, async () => {
  await setup(); await first()
  const e = await previewSymbolSplit('ALFA', null)
  await then()
  const before = await dump()
  await expect(saveSymbolSplit('ALFA', null, e.print)).rejects.toBeInstanceOf(SplitChanged)
  expect(await dump()).toEqual(before)
  const fresh = await previewSymbolSplit('ALFA', null)
  await saveSymbolSplit('ALFA', null, fresh.print)
  expect(await getMeta('symbolSplits', null)).toBeNull()
})

it('#298: podgląd wymienia usuwane i przenoszone ustawienia; cena innego papieru nie blokuje', async () => {
  await setup(); await price('ALFA~2', 95)
  await meta('classOverrides', { 'ALFA~2': { sector: 'x' } })
  await meta('accountPrices', { 'X|1§ALFA~2': pin(1) })
  const e = await previewSymbolSplit('ALFA', null)
  expect([e.droppedPrices, e.settings.map(s => [s.setting, s.key, s.to])]).toEqual([1, [['classOverrides', 'ALFA~2', null], ['accountPrices', 'X|1§ALFA~2', 'X|1§ALFA']]])
  await price('BETA', 5)
  await saveSymbolSplit('ALFA', null, e.print)
  expect([(await db.prices.toArray()).map(p => p.symbol), await getMeta('classOverrides', {}), await getMeta('accountPrices', {})]).toEqual([['BETA'], {}, { 'X|1§ALFA': pin(1) }])
})

it('#298: zmiana z drugiej karty między przeliczeniem a transakcją – nic nie zapisano', async () => {
  await setup()
  const e = await previewSymbolSplit('ALFA', null), real = db.transaction.bind(db)
  const spy = vi.spyOn(db, 'transaction').mockImplementationOnce((async (...a: any[]) => { await price('ALFA~2', 7); return (real as any)(...a) }) as any)
  await expect(saveSymbolSplit('ALFA', null, e.print)).rejects.toBeInstanceOf(SplitChanged)
  spy.mockRestore()
  expect([await db.prices.get('ALFA~2'), await getMeta('symbolSplits', null)]).toMatchObject([{ price: 7 }, { ALFA: {} }])
})

it('#295: nowy rozdział dostaje znacznik, edycja starego go nie dodaje, kopia go zachowuje', async () => {
  await setup()
  const free = async () => (await getMeta<any>('symbolSplits', {})).ALFA.parts[0].free
  expect(await free()).toBe(true)
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  await db.meta.clear(); await restoreBackup(copy)
  expect(await free()).toBe(true)
  await legacy()
  await save({ ...await decision(), parts: [{ id: 'ALFA~2', name: 'Nowa nazwa', isins: [], free: true }] })
  expect(await free()).toBeUndefined()
})

it('#295: stary rozdział z ręcznym zakupem pyta; „osobny papier” zachowuje symbol, cenę i ustawienia (także po przywróceniu kopii)', async () => {
  await setupFile(); await account(); await manual(); await price('ALFA~2', 95); await meta('classOverrides', { 'ALFA~2': { sector: 'x' } }); await legacy()
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  expect(checkBackup(copy).warnings).toEqual([expect.stringContaining('pochodzi ze starszej wersji')])
  await db.tx.clear(); await restoreBackup(copy)
  const e = await previewSymbolSplit('ALFA', null)
  expect([e.uncertain.map(u => u.choice), e.droppedPrices, e.settings]).toEqual([[undefined], 0, []])
  await expect(saveSymbolSplit('ALFA', null, e.print)).rejects.toThrow('Najpierw wskaż')
  const choices = { [e.uncertain[0]!.key]: 'own' as const }
  const answered = await previewSymbolSplit('ALFA', null, choices)
  await saveSymbolSplit('ALFA', null, answered.print, choices)
  expect((await db.tx.toArray()).map(t => t.symbol).sort()).toEqual(['ALFA', 'ALFA', 'ALFA~2'])
  expect([await db.prices.get('ALFA~2'), await getMeta('classOverrides', {})]).toMatchObject([{ price: 95 }, { 'ALFA~2': { sector: 'x' } }])
})

it('#295: wybór mieszany – przypisany wpis wraca pod symbol, osobny zostaje razem z ceną', async () => {
  await setupFile(); await account(); await manual('Y|9', '04'); await manual('X|1', '07'); await price('ALFA~2', 95); await legacy()
  const e = await previewSymbolSplit('ALFA', null)
  const choices = Object.fromEntries(e.uncertain.map(u => [u.key, u.account === 'Y|9' ? 'own' as const : 'part' as const]))
  const answered = await previewSymbolSplit('ALFA', null, choices)
  await saveSymbolSplit('ALFA', null, answered.print, choices)
  expect((await db.tx.where('account').equals('Y|9').toArray()).map(t => t.symbol)).toEqual(['ALFA~2'])
  expect((await db.tx.where('account').equals('X|1').toArray()).map(t => t.symbol)).toEqual(['ALFA', 'ALFA', 'ALFA'])
  expect(await db.prices.get('ALFA~2')).toMatchObject({ price: 95 })
})

for (const choice of ['own', 'part'] as const) it(`#295: stan rachunku ręcznego pod identyfikatorem, odpowiedź „${choice}”`, async () => {
  await setupFile(); await account(true)
  const pos = { symbol: 'ALFA~2', name: 'ALFA~2', quantity: 1, price: 90, currency: 'PLN', value: 90, valueCurrency: 'PLN', cost: 90 }
  await db.snapshots.put({ account: 'Y|9', broker: 'Y', number: '9', asOf: '2026-03-09T12:00:00.000Z', manual: true, positions: [pos] })
  await legacy()
  const e = await previewSymbolSplit('ALFA', null)
  expect(e.uncertain).toHaveLength(1)
  const choices = { [e.uncertain[0]!.key]: choice }
  await saveSymbolSplit('ALFA', null, (await previewSymbolSplit('ALFA', null, choices)).print, choices)
  expect((await db.snapshots.get('Y|9'))!.positions[0]!.symbol).toBe(choice === 'own' ? 'ALFA~2' : 'ALFA')
})
