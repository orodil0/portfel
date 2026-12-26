import { setPaperNames } from '../src/core/paperId'
/** #68 wariant B: rozdział dwóch walorów spod jednego symbolu jako decyzja nakładana przy odczycie. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.reject(new Error('x')) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { importFile, ImportNeedsAccount } = await import('../src/importer') as any
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
const { db, exportAll, importAll, dataPrint } = await import('../src/db')
const { buildModel, readModelData, syncOpenings, createOpening } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit, undoSymbolSplit, SplitChanged, readSplits } = await import('../src/symbolSplits')
const { assign, partId, paperTx, paperSnapshots, splitFacts, validSplits, unassigned, SPLITS_KEY } = await import('../src/core/symbolSplit')
const { checkBackup } = await import('../src/core/backup')
import type { SymbolSplit } from '../src/core/symbolSplit'
import type { Tx } from '../src/core/types'

const A = 'IE0000000001', B = 'DE0000000002', P = partId('ABC', B)
const acc = (key: string) => db.accounts.put({ key, broker: key.split('|')[0], number: key.split('|')[1], label: key, wrapper: 'Zwykły' } as any)
let n = 0
const op = (account: string, date: string, type: Tx['type'], q: number, price: number, isin?: string, extra: Partial<Tx> = {}): Tx =>
  ({ account, date: `${date}T12:00:00.000Z`, type, symbol: 'ABC', name: 'ABC', quantity: q, price, currency: 'PLN', fee: 0, amount: 0, source: 'csv', extId: `t:${++n}`, ...(isin ? { isin } : {}), ...extra })
const decision = (extra: Partial<SymbolSplit> = {}): SymbolSplit => ({ symbol: 'ABC', parts: [{ id: P, name: 'ABC drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-12-25T08:00:00.000Z', ...extra })
const model = async () => buildModel(db, await readModelData())
const rows = async () => (await model()).holdings.map(h => [h.account, h.symbol, h.quantity, Math.round(h.cost * 100) / 100]).sort()
const income = async (y: number) => Math.round((await model()).engine.pit38(y).income * 100) / 100
const save = async (d: SymbolSplit | null) => saveSymbolSplit('ABC', d, (await previewSymbolSplit('ABC', d)).print)
/** Stan bazy bez numerów wierszy – do porównań „jak przed”. */
const state = async () => JSON.stringify([(await db.tx.toArray()).map(({ id: _id, ...t }) => t).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), await db.snapshots.toArray(), await db.meta.get(SPLITS_KEY) ?? null])

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); n = 0 })

/** Jeden rachunek z dwoma walorami pod symbolem (ISIN w operacjach) i drugi rachunek bez ISIN. */
async function two(order: 'ab' | 'ba' = 'ab') {
  await acc('M|1'); await acc('N|2')
  const a = [op('M|1', '2024-01-10', 'BUY', 10, 100, A)], b = [op('M|1', '2024-02-10', 'BUY', 5, 40, B), op('M|1', '2025-03-10', 'SELL', 4, 60, B)]
  const c = [op('N|2', '2024-05-10', 'BUY', 3, 50)]
  for (const part of order === 'ab' ? [a, b, c] : [c, b, a]) await db.tx.bulkAdd(part)
}

it('czysta logika: przypisanie w kolejności operacja, ISIN, rachunek; brak reguły = dane zostają przy symbolu', () => {
  const d = decision({ accounts: { 'N|2': P, 'K|3': '' }, ops: { 't:9': '' } })
  expect(assign(d, { account: 'M|1', isin: B })).toBe(P)
  expect(assign(d, { account: 'M|1', isin: A })).toBe('')
  expect(assign(d, { account: 'M|1', isin: B, key: 't:9' })).toBe('')
  expect(assign(d, { account: 'N|2' })).toBe(P)
  expect(assign(d, { account: 'K|3' })).toBe('')
  expect(assign(d, { account: 'M|1' })).toBeNull()
  const tx = [op('M|1', '2024-01-10', 'BUY', 1, 1, B), op('M|1', '2024-01-11', 'BUY', 1, 1)]
  expect(paperTx(tx, {})).toBe(tx)
  const out = paperTx(tx, { ABC: d })
  expect(out.map(t => [t.symbol, t.name])).toEqual([[P, 'ABC drugi'], ['ABC', 'ABC']])
  expect(out[1]).toBe(tx[1])
  expect(unassigned(tx, [], { ABC: d }).map(u => [u.account, u.ops.length])).toEqual([['M|1', 1]])
  const snap = { account: 'M|1', broker: 'M', number: '1', asOf: '2026-01-01T00:00:00.000Z', positions: [{ symbol: 'ABC', quantity: 2, value: 10, valueCurrency: 'PLN', cost: null, isin: B }, { symbol: 'ABC', quantity: 3, value: 30, valueCurrency: 'PLN', cost: null, isin: A }] } as any
  expect(paperSnapshots([snap], { ABC: d })[0]!.positions.map((p: any) => p.symbol)).toEqual([P, 'ABC'])
  const reg = { ABC: [{ field: 'isin', value: A }, { field: 'isin', value: B }, { field: 'name', value: 'x' }] } as any
  const facts = splitFacts(reg, { ABC: d }) as any
  expect([facts.ABC.map((f: any) => f.value), facts[P].map((f: any) => f.value)]).toEqual([[A, 'x'], [B]])
})

it('format decyzji: identyfikator waloru zaczyna się od symbolu, ISIN-y bez powtórzeń, przypisania tylko do własnych walorów', () => {
  expect(validSplits({ ABC: decision() })).toBe(true)
  expect(validSplits({})).toBe(true)
  expect(validSplits({ ABC: decision({ parts: [{ id: 'XYZ', name: 'x', isins: [] }] }) })).toBe(false)
  expect(validSplits({ ABC: decision({ parts: [] }) })).toBe(false)
  expect(validSplits({ ABC: decision({ accounts: { 'N|2': 'ABC~inny' } }) })).toBe(false)
  expect(validSplits({ ABC: decision({ parts: [{ id: P, name: 'x', isins: [B, B] }] }) })).toBe(false)
  expect(validSplits({ ABC: { ...decision(), symbol: 'INNY' } })).toBe(false)
  expect(validSplits({ ABC: decision(), [P]: { ...decision(), symbol: P, parts: [{ id: `${P}~x`, name: 'x', isins: [] }] } })).toBe(false)
  expect(validSplits([])).toBe(false)
})

for (const order of ['ab', 'ba'] as const) it(`dwa walory na jednym rachunku i na dwóch (kolejność danych ${order}): osobne partie, koszt i wynik sprzedaży`, async () => {
  await two(order)
  // bez decyzji: sprzedaż 4 sztuk schodzi z najstarszej partii po 100 zł
  expect(await rows()).toEqual([['M|1', 'ABC', 11, 800], ['N|2', 'ABC', 3, 150]])
  expect(await income(2025)).toBe(-160)
  const pre = await previewSymbolSplit('ABC', decision({ accounts: { 'N|2': P } }))
  expect(pre.years).toEqual([{ year: 2025, before: { year: 2025, income: -160, tax: 0 }, after: { year: 2025, income: 80, tax: 15 } }])
  expect(pre.unassigned).toEqual([])
  expect(pre.holdings.after.map(h => [h.account, h.symbol, h.quantity, h.cost])).toEqual([['M|1', 'ABC', 10, 1000], ['M|1', P, 1, 40], ['N|2', P, 3, 150]])
  const raw = JSON.stringify(await db.tx.toArray())
  await saveSymbolSplit('ABC', decision({ accounts: { 'N|2': P } }), pre.print)
  // operacje w bazie bez zmian – zapisana jest tylko decyzja
  expect(JSON.stringify(await db.tx.toArray())).toBe(raw)
  expect(await rows()).toEqual([['M|1', 'ABC', 10, 1000], ['M|1', P, 1, 40], ['N|2', P, 3, 150]])
  expect(await income(2025)).toBe(80)
  const m = await model()
  expect(m.holdings.find(h => h.symbol === P)!.name).toBe('ABC drugi')
  expect(m.conflicts.size).toBe(0)
  expect(m.splitPending).toEqual([])
})

it('„Cofnij rozdział” przywraca stan sprzed decyzji; zmiana danych po podglądzie blokuje zapis', async () => {
  await two()
  const before: unknown[] = [await rows(), await income(2025), await state(), (await dataPrint()).digest]
  await save(decision({ accounts: { 'N|2': P } }))
  expect((await dataPrint()).digest).not.toBe(before[3])
  const pre = await previewSymbolSplit('ABC', null)
  expect(pre.years[0]!.after.income).toBe(-160)
  await db.tx.add(op('M|1', '2025-06-01', 'BUY', 1, 70, B))
  await expect(undoSymbolSplit('ABC', pre.print)).rejects.toBeInstanceOf(SplitChanged)
  expect(Object.keys(await readSplits())).toEqual(['ABC'])
  await db.tx.where('extId').equals(`t:${n}`).delete()
  await undoSymbolSplit('ABC', (await previewSymbolSplit('ABC', null)).print)
  expect([await rows(), await income(2025), await state(), (await dataPrint()).digest]).toEqual(before)
  expect(await db.meta.get(SPLITS_KEY)).toBeUndefined()
})

it('operacja bez ISIN na rachunku z oboma walorami: czeka na przypisanie, wynik rachunku niepewny; przypisanie ręczne ją przenosi', async () => {
  await two()
  await db.tx.add(op('M|1', '2025-07-01', 'BUY', 2, 45, undefined, { extId: 'nowa' }))
  await save(decision({ accounts: { 'N|2': P } }))
  const m = await model()
  expect(m.splitPending.map(u => [u.symbol, u.account, u.ops.map(t => t.extId)])).toEqual([['ABC', 'M|1', ['nowa']]])
  expect(m.holdings.filter(h => h.account === 'M|1').map(h => [h.symbol, h.quantity, h.ambiguous])).toEqual([['ABC', 12, 'lots'], [P, 1, 'lots']])
  expect(m.holdings.find(h => h.account === 'N|2')!.ambiguous).toBeUndefined()
  await save(decision({ accounts: { 'N|2': P }, ops: { nowa: P } }))
  const after = await model()
  expect(after.splitPending).toEqual([])
  expect(after.holdings.filter(h => h.account === 'M|1').map(h => [h.symbol, h.quantity, h.ambiguous])).toEqual([['ABC', 10, undefined], [P, 3, undefined]])
})

it('podział akcji jednego waloru nie zmienia liczby sztuk drugiego', async () => {
  await two()
  await db.tx.add(op('M|1', '2025-09-01', 'SPLIT', 2, 0, B))
  const joined = (await rows()).find(r => r[0] === 'M|1')!
  await save(decision({ accounts: { 'N|2': P } }))
  const r = await rows()
  expect(r.find(x => x[0] === 'M|1' && x[1] === 'ABC')![2]).toBe(10)
  expect(r.find(x => x[0] === 'M|1' && x[1] === P)![2]).toBe(2)
  expect(joined[2]).not.toBe(12) // bez rozdziału podział objąłby oba walory
})

it('bilans otwarcia z raportu: po rozdziale osobny wpis i koszt każdego waloru, po cofnięciu znów jeden wpis ze wspólnym kosztem', async () => {
  await acc('P|9')
  await db.snapshots.put({ account: 'P|9', broker: 'P', number: '9', asOf: '2025-01-10T12:00:00.000Z', cash: 0, cashCurrency: 'PLN',
    positions: [{ symbol: 'ABC', quantity: 10, value: 1200, valueCurrency: 'PLN', cost: 1000, isin: A }, { symbol: 'ABC', quantity: 5, value: 300, valueCurrency: 'PLN', cost: 200, isin: B }] } as any)
  await db.tx.add(op('P|9', '2025-03-10', 'SELL', 4, 70, B))
    await createOpening(['P|9']); await syncOpenings()
  const open = async () => (await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => [t.symbol, t.quantity, t.price, t.extId]).sort()
  expect(await open()).toEqual([['ABC', 15, 80, 'opening:P|9:ABC']])
  const before: unknown[] = [await rows(), await income(2025), await open()]
  expect(before[1]).toBe(-40) // 4 × (70 − 80)
  const pre = await previewSymbolSplit('ABC', decision())
  expect(pre.openings).toBe(2)
  await saveSymbolSplit('ABC', decision(), pre.print)
  // w bazie oba wpisy pod symbolem z pliku; walor rozpoznaje stały identyfikator wpisu
  expect(await open()).toEqual([['ABC', 10, 100, 'opening:P|9:ABC'], ['ABC', 5, 40, `opening:P|9:${P}`]])
  expect(await rows()).toEqual([['P|9', 'ABC', 10, 1000], ['P|9', P, 1, 40]])
  expect(await income(2025)).toBe(120) // 4 × (70 − 40)
  await syncOpenings()
  expect(await open()).toEqual([['ABC', 10, 100, 'opening:P|9:ABC'], ['ABC', 5, 40, `opening:P|9:${P}`]])
  await save(null)
  await syncOpenings()
  expect([await rows(), await income(2025), await open()]).toEqual(before)
})

it('bilans otwarcia z ceną poprawioną przez użytkownika zostaje przy rozdziale i przy cofnięciu', async () => {
  await acc('P|9')
  await db.snapshots.put({ account: 'P|9', broker: 'P', number: '9', asOf: '2025-01-10T12:00:00.000Z', cash: 0, cashCurrency: 'PLN',
    positions: [{ symbol: 'ABC', quantity: 10, value: 1200, valueCurrency: 'PLN', cost: 1000, isin: A }, { symbol: 'ABC', quantity: 5, value: 300, valueCurrency: 'PLN', cost: 200, isin: B }] } as any)
  await db.tx.add(op('P|9', '2025-03-10', 'SELL', 4, 70, B))
    await createOpening(['P|9'])
  const row = (await db.tx.toArray()).find(t => t.source === 'opening' && t.type === 'BUY')!
  await db.tx.update(row.id!, { price: 77, handEdited: true })
  expect((await previewSymbolSplit('ABC', decision())).openingsToCheck).toBe(1)
  await save(decision())
  expect((await db.tx.get(row.id!))!.price).toBe(77)
  await save(null)
  expect((await db.tx.get(row.id!))!.price).toBe(77)
})

it('kopia zapasowa: decyzja w osobnej sekcji, przywrócenie odtwarza rozdział, kopia sprzed rozdziału go usuwa, uszkodzona sekcja odrzuca kopię', async () => {
  await two()
  const plain = await exportAll()
  expect(SPLITS_KEY in plain).toBe(false)
  await save(decision({ accounts: { 'N|2': P } }))
  const withSplit = await exportAll(), split = [await rows(), await income(2025)]
  expect((withSplit as any)[SPLITS_KEY].ABC.parts[0].id).toBe(P)
  expect('symbolSplits' in withSplit.settings).toBe(false)
  expect(checkBackup(JSON.parse(JSON.stringify(withSplit))).splits).toBe(true)
  await importAll(JSON.parse(JSON.stringify(plain)))
  expect(await db.meta.get(SPLITS_KEY)).toBeUndefined()
  expect(await income(2025)).toBe(-160)
  await importAll(JSON.parse(JSON.stringify(withSplit)))
  expect([await rows(), await income(2025)]).toEqual(split)
  await save(null)
  expect(await income(2025)).toBe(-160)
  expect(() => checkBackup({ ...JSON.parse(JSON.stringify(withSplit)), [SPLITS_KEY]: { ABC: { symbol: 'ABC' } } })).toThrow(/rozdział walorów/)
})

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const file = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, text: async () => H + body, arrayBuffer: async () => new TextEncoder().encode(H + body).buffer }) as unknown as File
async function load(f: File) { let opt: any = {}; for (let i = 0; i < 3; i++) { try { return await importFile(f, opt) } catch (e: any) {
  if (e instanceof ImportNeedsAccount) opt = { ...opt, accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed }; else throw e } } throw new Error('pytania') }
const undoFile = async (name: string) => { const e = (await importJournal()).find((x: any) => x.file === name && !x.undone)!; const p = await previewImportUndo(e.id); await undoImport(e.id, p!.print); await syncOpenings() }

it('import, cofnięcie importu i ponowny import nie ruszają decyzji; operacje przypisane ręcznie wracają do swojego waloru', async () => {
  await load(file('a.csv', '2026-03-02;X;1;DEPOSIT;;;;PLN;;5000\n2026-03-03;X;1;BUY;ABC;10;100;PLN;;\n')); await syncOpenings()
  await load(file('b.csv', '2026-03-05;X;1;BUY;ABC;5;40;PLN;;\n2026-03-09;X;1;SELL;ABC;4;60;PLN;;\n')); await syncOpenings()
  const second = (await db.tx.toArray()).filter(t => t.symbol === 'ABC' && t.date > '2026-03-04')
  expect(second.length).toBe(2)
  await save(decision({ parts: [{ id: P, name: 'ABC drugi', isins: [] }], accounts: { 'X|1': '' }, ops: Object.fromEntries(second.map(t => [t.extId!, P])) }))
  const split = [await rows(), await income(2026)]
  expect(split).toEqual([[['X|1', 'ABC', 10, 1000], ['X|1', P, 1, 40]], 80])
  const saved = JSON.stringify(await db.meta.get(SPLITS_KEY))
  await undoFile('b.csv')
  expect(JSON.stringify(await db.meta.get(SPLITS_KEY))).toBe(saved)
  expect(await rows()).toEqual([['X|1', 'ABC', 10, 1000]])
  await load(file('b.csv', '2026-03-05;X;1;BUY;ABC;5;40;PLN;;\n2026-03-09;X;1;SELL;ABC;4;60;PLN;;\n')); await syncOpenings()
  expect([await rows(), await income(2026)]).toEqual(split)
  expect((await model()).splitPending).toEqual([])
  await undoFile('a.csv')
  expect(JSON.stringify(await db.meta.get(SPLITS_KEY))).toBe(saved)
  expect((await rows()).filter(r => r[1] === P)).toEqual([['X|1', P, 1, 40]])
})

it('wynik z decyzją = wynik danych, w których drugi walor ma od początku własny symbol (losowe historie)', async () => {
  let seed = 68
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  for (let round = 0; round < 12; round++) {
    await Promise.all(db.tables.map(t => t.clear())); n = 0
    await acc('M|1'); await acc('N|2')
    const held: Record<string, number> = {}, list: Tx[] = []
    for (let i = 0; i < 30; i++) {
      const account = rnd() < 0.6 ? 'M|1' : 'N|2', isin = account === 'N|2' ? undefined : rnd() < 0.5 ? A : B, k = `${account}${isin ?? ''}`
      const day = `${2023 + Math.floor(i / 12)}-${String(1 + (i % 12)).padStart(2, '0')}-1${i % 9}`
      const sell = (held[k] ?? 0) > 2 && rnd() < 0.4, q = sell ? 1 + Math.floor(rnd() * (held[k]! - 1)) : 1 + Math.floor(rnd() * 9)
      held[k] = (held[k] ?? 0) + (sell ? -q : q)
      list.push(op(account, day, sell ? 'SELL' : 'BUY', q, Math.round(20 + rnd() * 100), isin))
    }
    const d = decision({ accounts: { 'N|2': P } })
    const view = async () => { const m = await model(); return JSON.stringify([m.holdings.map(h => [h.account, h.symbol, h.quantity, Math.round(h.cost * 100)]).sort(), [2023, 2024, 2025].map(y => { const p = m.engine.pit38(y); return [Math.round(p.revenue * 100), Math.round(p.cost * 100)] })]) }
    // wzorzec: drugi walor zapisany pod własnym symbolem
    await db.tx.bulkAdd(list.map(t => (t.isin === B || t.account === 'N|2' ? { ...t, symbol: P, name: 'ABC drugi' } : t)))
    const want = await view()
    await db.tx.clear()
    await db.tx.bulkAdd(list.sort(() => rnd() - 0.5))
    const joined = await view()
    await save(d)
    expect(await view()).toBe(want)
    await save(null)
    expect(await view()).toBe(joined)
  }
})

// ── część 2: cena, notowania i ustawienia drugiego waloru; wpisy dodane po rozdziale ──
const { classify } = await import('../src/core/classify')
const { symLabel } = await import('../src/core/assetId')
const { fileSymbol, isPartId } = await import('../src/core/paperId')
const { feedIdOf, setQuoteSymbols } = await import('../src/feedData')
const { feedLookup } = await import('../src/core/sources/feed')

it('drugi walor ma własną cenę: nie dziedziczy ceny symbolu, a walor przy symbolu ją zachowuje', async () => {
  await two()
  await db.prices.put({ symbol: 'ABC', price: 120, currency: 'PLN', asOf: '2026-12-01T00:00:00.000Z', source: 'ręcznie' })
  await save(decision({ accounts: { 'N|2': P } }))
  const value = async () => (await model()).holdings.map(h => [h.account, h.symbol, h.value === null ? null : Math.round(h.value)]).sort()
  expect(await value()).toEqual([['M|1', 'ABC', 1200], ['M|1', P, null], ['N|2', P, null]])
  await db.prices.put({ symbol: P, price: 50, currency: 'PLN', asOf: '2026-12-02T00:00:00.000Z', source: 'ręcznie' })
  expect(await value()).toEqual([['M|1', 'ABC', 1200], ['M|1', P, 50], ['N|2', P, 150]])
  // cofnięcie rozdziału usuwa cenę waloru, który przestaje istnieć (podgląd to zapowiada); wspólna cena wraca dla całości
  const pre = await previewSymbolSplit('ABC', null)
  expect(pre.droppedPrices).toBe(1)
  await undoSymbolSplit('ABC', pre.print)
  expect(await db.prices.get(P)).toBeUndefined()
  // bez decyzji dane znów pokazują dwa ISIN pod symbolem, więc wspólna cena jest wstrzymana jak przed rozdziałem
  expect(await value()).toEqual([['M|1', 'ABC', null], ['N|2', 'ABC', null]])
})

it('symbol z pliku decyduje o rozpoznaniu waloru (giełda, źródło dywidendy), ustawienia są osobne; etykieta pokazuje nazwę', async () => {
  const id = partId('XYZ.DE', B)
  // sam znak „~” nie robi z symbolu waloru – dopiero zapisana decyzja (#295)
  expect([isPartId(id), fileSymbol(id)]).toEqual([false, id])
  setPaperNames([[id, 'Drugi fundusz'], [partId('VWCE.DE', B), 'inny']])
  expect([fileSymbol(id), fileSymbol('XYZ.DE'), isPartId(id), isPartId('XYZ.DE'), isPartId('~x')]).toEqual(['XYZ.DE', 'XYZ.DE', true, false, false])
  expect(classify(id, 'X', 'EUR').market).toBe(classify('XYZ.DE', 'X', 'EUR').market)
  expect(classify(id, 'X', 'EUR', { 'XYZ.DE': { sector: 'wspólny' } }).sector).not.toBe('wspólny')
  expect(classify(id, 'X', 'EUR', { [id]: { sector: 'własny' } }).sector).toBe('własny')
  // wbudowana klasyfikacja znanego symbolu dotyczy waloru przy symbolu, nie wydzielonego
  expect(classify(partId('VWCE.DE', B), 'X', 'EUR').market).not.toBe(classify('VWCE.DE', 'X', 'EUR').market)
  await acc('M|1')
  await db.tx.bulkAdd([{ ...op('M|1', '2024-01-10', 'BUY', 10, 100, B), symbol: 'XYZ.DE', name: 'XYZ.DE' }, { ...op('M|1', '2025-05-10', 'DIVIDEND', 0, 0, B), symbol: 'XYZ.DE', name: 'XYZ.DE', amount: 100 }])
  const divs = async () => (await model()).engine.dividends(2025).map((d: any) => [d.symbol, d.source])
  const joined = await divs()
  await db.meta.put({ key: SPLITS_KEY, value: { 'XYZ.DE': { symbol: 'XYZ.DE', parts: [{ id, name: 'Drugi fundusz', isins: [B] }], accounts: {}, ops: {}, at: 'x' } } })
  expect(await divs()).toEqual([[id, joined[0]![1]]])
  expect(symLabel(id)).toBe('XYZ.DE · Drugi fundusz')
  expect((await model()).holdings[0]!.name).toBe('Drugi fundusz')
})

it('notowania: wydzielony walor korzysta tylko z własnego symbolu notowań, nigdy z notowań symbolu z pliku', async () => {
  const idx = { updated: '2026-12-24', items: [{ id: 'ABC.WA', label: 'ABC' }, { id: 'ABD.WA', label: 'ABD' }] } as any
  expect(feedLookup(idx).find('ABC')).toBe('ABC.WA')
  await db.meta.put({ key: 'feedIndex', value: idx })
  setPaperNames([[P, 'ABC drugi']]); setQuoteSymbols(new Map())
  expect(await feedIdOf(P)).toBeNull()
  setQuoteSymbols(new Map([[P, 'ABD']]))
  expect([await feedIdOf('ABC'), await feedIdOf('ABD'), await feedIdOf(P)]).toEqual(['ABC.WA', 'ABD.WA', 'ABD.WA'])
  expect(validSplits({ ABC: decision({ parts: [{ id: P, name: 'x', isins: [B], quote: 'ABD' }] }) })).toBe(true)
  expect(validSplits({ ABC: decision({ parts: [{ id: P, name: 'x', isins: [B], quote: ' ' }] }) })).toBe(false)
  expect(validSplits({ ABC: decision({ parts: [{ id: `${P}~x`, name: 'x', isins: [B] }] }) })).toBe(false)
  await two()
  await save(decision({ parts: [{ id: P, name: 'ABC drugi', isins: [B], quote: 'ABD' }] }))
  setQuoteSymbols(new Map())
  await model() // budowa modelu przekazuje symbole notowań z decyzji
  expect(await feedIdOf(P)).toBe('ABD.WA')
  // sam podgląd innej decyzji nie zmienia notowań ani etykiet
  await previewSymbolSplit('ABC', null)
  expect([await feedIdOf(P), symLabel(P)]).toEqual(['ABD.WA', 'ABC · ABC drugi'])
})

it('wpis dodany w aplikacji pod wydzielonym walorem należy do niego; po cofnięciu rozdziału wraca pod symbol z pliku', async () => {
  await two()
  await save(decision({ accounts: { 'N|2': P } }))
  await db.tx.add({ account: 'M|1', date: '2025-08-01T12:00:00.000Z', type: 'BUY', symbol: P, quantity: 2, price: 30, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })
  expect((await rows()).filter(r => r[0] === 'M|1')).toEqual([['M|1', 'ABC', 10, 1000], ['M|1', P, 3, 100]])
  expect((await model()).splitPending).toEqual([])
  await save(null)
  expect((await db.tx.toArray()).some(t => t.symbol === P)).toBe(false)
  expect((await rows()).filter(r => r[0] === 'M|1')).toEqual([['M|1', 'ABC', 13, 860]])
})

it('cena z raportu: każdy walor dostaje cenę ze swojej pozycji, niezależnie od kolejności raportów; cofnięcie rozdziału nic nie zostawia', async () => {
  const { paperPrices } = await import('../src/core/symbolSplit')
  const snap = (account: string, day: string, isin: string, q: number, value: number) => ({ account, broker: account.split('|')[0], number: account.split('|')[1], asOf: `${day}T12:00:00.000Z`,
    positions: [{ symbol: 'ABC', name: 'ABC', quantity: q, price: value / q, currency: 'PLN', value, valueCurrency: 'PLN', cost: null, isin }] }) as any
  const sA = snap('P|1', '2026-12-10', A, 10, 1200), sB = snap('R|2', '2026-12-14', B, 5, 250)
  const d = { ABC: decision() }
  for (const order of [[sA, sB], [sB, sA]]) {
    // tabela cen: ostatni wczytany raport z nowszą datą wygrywa – tu zawsze raport drugiego waloru (14.12)
    const table = [{ symbol: 'ABC', price: 50, currency: 'PLN', asOf: sB.asOf, source: 'R' }]
    const out = new Map(paperPrices(table, order, d).map(p => [p.symbol, [p.price, p.asOf.slice(0, 10), p.source]]))
    expect([out.get('ABC'), out.get(P)]).toEqual([[120, '2026-12-10', 'P'], [50, '2026-12-14', 'R']])
  }
  // nowsza własna cena wydzielonego waloru (wpisana albo z notowań) wygrywa z raportem; cena symbolu z notowań zostaje
  const own = paperPrices([{ symbol: 'ABC', price: 130, currency: 'PLN', asOf: '2026-12-20', source: 'notowania' }, { symbol: P, price: 55, currency: 'PLN', asOf: '2026-12-21T00:00:00.000Z', source: 'ręcznie' }], [sA, sB], d)
  expect(own.map(p => [p.symbol, p.price]).sort()).toEqual([['ABC', 130], [P, 55]])
  // raport z oboma walorami pod symbolem: cena symbolu liczona tylko z jego pozycji
  const both = { ...sA, positions: [...sA.positions, ...snap('P|1', '2026-12-10', B, 5, 250).positions] }
  const mixed = new Map(paperPrices([{ symbol: 'ABC', price: 1450 / 15, currency: 'PLN', asOf: both.asOf, source: 'P' }], [both], d).map(p => [p.symbol, p.price]))
  expect([mixed.get('ABC'), mixed.get(P)]).toEqual([120, 50])
  expect(paperPrices(own, [sA, sB], {})).toBe(own)
  // w modelu: rachunki tylko z raportem, wycena każdego waloru własną ceną
  await acc('P|1'); await acc('R|2')
  await db.snapshots.bulkPut([sA, sB]); await db.prices.put({ symbol: 'ABC', price: 50, currency: 'PLN', asOf: sB.asOf, source: 'R' })
  const pricesBefore = JSON.stringify(await db.prices.toArray())
  await save(decision())
  const m = await model()
  expect(m.holdings.map(h => [h.account, h.symbol, h.price]).sort()).toEqual([['P|1', 'ABC', 120], ['R|2', P, 50]])
  await save(null)
  expect(JSON.stringify(await db.prices.toArray())).toBe(pricesBefore)
})

// ── bilans otwarcia utworzony ze starszego raportu (uwagi z odbioru #278) ──
const pr = (day: string, a: [number, number] | null, b: [number, number] | null) => ({ account: 'P|9', broker: 'P', number: '9', asOf: `${day}T12:00:00.000Z`, cash: 0, cashCurrency: 'PLN', positions: [
  ...(a ? [{ symbol: 'ABC', quantity: a[0], value: a[0] * 300, valueCurrency: 'PLN', cost: a[0] * a[1], isin: A }] : []),
  ...(b ? [{ symbol: 'ABC', quantity: b[0], value: b[0] * 50, valueCurrency: 'PLN', cost: b[0] * b[1], isin: B }] : [])] }) as any
const held = async () => (await model()).holdings.map(h => [h.symbol, h.quantity, Math.round(h.cost)])
async function opened() {
  await acc('P|9')
  await db.snapshots.put(pr('2025-01-10', [20, 200], [30, 40])); await db.tx.add(op('P|9', '2025-03-10', 'SELL', 4, 60, B)); await createOpening(['P|9'])
}
const newer = async () => { await db.tx.add(op('P|9', '2025-04-10', 'BUY', 4, 260, A)); await db.snapshots.put(pr('2025-06-10', [24, 210], [26, 40])); await syncOpenings() }

it('nowszy raport z innym kosztem niż bilans, potem rozdział: walor przy symbolu dostaje własny koszt z raportu, nie średnią obu', async () => {
  await opened(); await newer()
  expect((await db.tx.toArray()).find(t => t.extId === 'opening:P|9:ABC')!.price).toBe(104)
  const pre = await previewSymbolSplit('ABC', decision())
  expect(pre.openingsToCheck).toBe(0)
  await saveSymbolSplit('ABC', decision(), pre.print)
  expect((await db.tx.toArray()).find(t => t.extId === 'opening:P|9:ABC')!.price).toBe(210)
  expect((await readSplits()).ABC!.openings!['opening:P|9:ABC']!.price).toBe(104)
  // zapamiętana cena przechodzi przez kopię zapasową i przez poprawienie decyzji
  const copy = JSON.parse(JSON.stringify(await exportAll()))
  expect(checkBackup(copy).splits).toBe(true)
  await save(decision({ ops: { 't:1': P } }))
  expect((await readSplits()).ABC!.openings!['opening:P|9:ABC']!.price).toBe(104)
  await importAll(copy)
  await save(null)
  expect((await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => [t.extId, t.price])).toEqual([['opening:P|9:ABC', 104]])
})

it('rozdział, nowszy raport z innym kosztem, „Cofnij rozdział”: wspólny wpis wraca do ceny sprzed rozdziału', async () => {
  await opened()
  const before = await income(2025)
  await save(decision()); await newer()
  await save(null)
  expect(await income(2025)).toBe(before)
  expect(await held()).toEqual([['ABC', 50, 5824]])
})

it('rozdział, raport znika, cofnięcie, raport wraca: jeden wpis bilansu z ceną sprzed rozdziału', async () => {
  await opened()
  await save(decision())
  await db.snapshots.clear()
  await save(null)
  expect((await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => [t.extId, t.quantity, t.price])).toEqual([['opening:P|9:ABC', 50, 104]])
  await db.snapshots.put(pr('2025-01-10', [20, 200], [30, 40])); await syncOpenings()
  expect(await held()).toEqual([['ABC', 46, 4784]])
})

it('rozdział bez raportu rachunku: kosztu wspólnego wpisu nie da się rozdzielić – podgląd to mówi, cena zostaje', async () => {
  await opened()
  await db.snapshots.clear()
  const pre = await previewSymbolSplit('ABC', decision())
  expect(pre.openingsToCheck).toBe(1)
  await saveSymbolSplit('ABC', decision(), pre.print)
  expect((await db.tx.toArray()).find(t => t.extId === 'opening:P|9:ABC')!.price).toBe(104)
  expect(validSplits({ ABC: decision({ openings: { x: { price: -1, date: 'd', currency: 'PLN' } } }) })).toBe(false)
  expect(validSplits({ ABC: decision({ openings: { x: 104 as any } }) })).toBe(false)
  expect(validSplits({ ABC: decision({ openings: { x: { price: 104, date: 'd', currency: 'PLN', hand: true } } }) })).toBe(true)
})
