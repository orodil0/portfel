/** #322: przy dwóch raportach z tej samej chwili cofnięcie nowszego daje to, co wczytanie samych pozostałych. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db, exportAll, importAll } = await import('../src/db') as any
const { importFile, ImportNeedsAccount, ImportNeedsOverlap } = await import('../src/importer') as any
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')

const text = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer }) as unknown as File
async function load(f: File) { let opt: any = {}; for (let i = 0; i < 4; i++) { try { return await importFile(f, opt) } catch (e: any) {
  if (e instanceof ImportNeedsAccount) opt = { ...opt, accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed }
  else if (e instanceof ImportNeedsOverlap) opt = { ...e.answers, overlap: { print: e.print, distinct: [] } }
  else throw e } } throw new Error('pytania') }
const rep = (name: string, day: string, q: number, price: number, cost?: number) => text(`${name}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy',
  `ETFX ${q} ${price},00 PLN ${q * price},00 PLN`, 'ISIN: IE0000000001', ...(cost ? [`Koszt nabycia: ${cost},00 PLN`] : [])].join('\n'))
const undo = async (file: string) => { const e = (await importJournal()).find(x => x.file === file && !x.undone)!; const p = (await previewImportUndo(e.id))!; await undoImport(e.id, p.print); return p }
const wipe = () => Promise.all(db.tables.map((t: any) => t.clear()))
const state = async () => JSON.stringify([(await db.snapshots.toArray()).map((s: any) => [s.asOf, s.positions.map((p: any) => [p.quantity, p.value, p.cost])]), (await db.prices.toArray()).map((p: any) => [p.symbol, p.price])])
const perms = <T,>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])))
beforeEach(wipe)

const M = '2026-03-08', K = '2026-04-08'
for (const [label, q, price] of [['inna ilość i cena', 2, 160], ['inna ilość', 2, 100], ['inna cena', 1, 160], ['ten sam skład, inny koszt', 1, 100]] as const) it(`każda kolejność i każde cofnięcie: ${label}`, async () => {
  const files = { a: () => rep('a', M, 1, 100, 70), b: () => rep('b', M, q, price, 120), c: () => rep('c', K, 1, 175) }
  for (const order of perms(['a', 'b', 'c'] as const)) for (const out of ['a', 'b', 'c'] as const) {
    await wipe()
    for (const n of order) if (n !== out) await load(files[n]())
    const want = await state()
    await wipe()
    for (const n of order) await load(files[n]())
    const copy = JSON.parse(JSON.stringify(await exportAll())); await wipe(); await importAll(copy)
    await undo(`${out}.pdf`)
    expect(await state(), `${order.join('')} bez ${out}`).toBe(want)
  }
})

it('starszy dziennik (bez chwili raportu i wierszy bez kosztu): ACB i BCA też dają wynik jak bez C', async () => {
  const files = { a: () => rep('a', M, 1, 100, 70), b: () => rep('b', M, 2, 160, 120), c: () => rep('c', K, 1, 175) }
  for (const order of [['a', 'c', 'b'], ['b', 'c', 'a']] as const) {
    await wipe()
    for (const n of order) if (n !== 'c') await load(files[n]())
    const want = await state()
    await wipe()
    for (const n of order) await load(files[n]())
    const j = (await db.meta.get('importJournal'))!.value as any
    await db.meta.put({ key: 'importJournal', value: { ...j, entries: j.entries.map(({ report: _r, bare: _b, ...e }: any) => e) } })
    await undo('c.pdf')
    expect(await state(), order.join('')).toBe(want)
  }
})

it('podgląd mówi, który raport wraca, gdy dwa z tej samej chwili różnią się składem', async () => {
  for (const order of [['a', 'b'], ['b', 'a']]) {
    await wipe()
    const files: Record<string, File> = { a: rep('a', M, 1, 100, 70), b: rep('b', M, 2, 160, 120) }
    await load(files[order[0]!]!); await load(rep('c', K, 1, 175)); await load(files[order[1]!]!)
    const later = order[1] === 'a' ? 1 : 2
    expect((await undo('c.pdf')).restore.join(' ')).toContain(`wraca wczytany później: ETFX ${later} szt.; drugi podaje co innego`)
  }
})
