/** #314: stan rachunku starszy niż wczytany raport – ostrzeżenie i cofanie powtórnego importu. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db, getMeta } = await import('../src/db')
const { importFile, ImportNeedsAccount, ImportNeedsOverlap } = await import('../src/importer') as any
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
const { readRegistry } = await import('../src/brokers/instruments')
const { staleStates } = await import('../src/core/staleState')

const text = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer }) as unknown as File
async function load(f: File) { let opt: any = {}; for (let i = 0; i < 4; i++) { try { return await importFile(f, opt) } catch (e: any) {
  if (e instanceof ImportNeedsAccount) opt = { ...opt, accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed }
  else if (e instanceof ImportNeedsOverlap) opt = { ...e.answers, overlap: { print: e.print, distinct: [] } }
  else throw e } } throw new Error('pytania') }
const entry = async (file: string) => (await importJournal()).find(x => x.file === file && !x.undone)!
const undo = async (file: string) => { const p = (await previewImportUndo((await entry(file)).id))!; await undoImport((await entry(file)).id, p.print); return p }
const rep = (name: string, day: string, q: number, price: number, cost?: number, account = '11223344') => text(name, ['INSTRUMENTY FINANSOWE RAPORT', `Rachunek inwestycyjny: ${account}`, `Stan na: ${day} 17:00:00`, 'Rynek kasowy',
  `ETFX ${q} ${price},00 PLN ${q * price},00 PLN`, 'ISIN: IE0000000001', ...(cost ? [`Koszt nabycia: ${cost},00 PLN`] : [])].join('\n'))
const april = () => rep('k.pdf', '2026-04-08', 1, 390, 290)
const state = async () => (await db.snapshots.toArray()).map(s => [s.account, s.asOf.slice(0, 10), s.positions[0]!.quantity])
const stale = async () => staleStates(await db.snapshots.toArray(), (await getMeta<any>('importJournal', { entries: [] })).entries, await readRegistry())
beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

/** Stan po dawnym błędzie: wczytany marzec, luty i kwiecień, a zapisany raport to luty (jak po cofnięciu marca przed #313). */
const broken = async () => {
  await load(rep('l.pdf', '2026-02-08', 2, 75, 125)); const old = (await db.snapshots.toArray())[0]!
  await db.tables.reduce(async (p, t) => { await p; await t.clear() }, Promise.resolve())
  await load(rep('m.pdf', '2026-03-08', 2, 115)); await load(rep('l.pdf', '2026-02-08', 2, 75, 125)); await load(april())
  await db.snapshots.put(old)
}

it('poprawne wczytanie, cofnięcia i drugi rachunek nie dają ostrzeżenia', async () => {
  await load(rep('m.pdf', '2026-03-08', 2, 115)); await load(rep('l.pdf', '2026-02-08', 2, 75, 125)); await load(april())
  await load(rep('inny.pdf', '2026-01-08', 3, 10, 20, '99887766'))
  expect(await stale()).toEqual([])
  for (const file of ['m.pdf', 'k.pdf', 'l.pdf']) { const p = await undo(file); expect(p.restore.join(' ')).not.toContain('⚠'); expect(await stale()).toEqual([]) }
})

it('stan starszy niż wczytany raport: ostrzeżenie z dniem, znika po ponownym wczytaniu, a cofnięcie powtórnego importu zostawia kwiecień', async () => {
  await broken()
  await load(rep('inny.pdf', '2026-01-08', 3, 10, 20, '99887766'))
  expect(await stale()).toEqual([{ account: 'PKO|11223344', have: '2026-02-08', day: '2026-04-08' }])
  await load(april())
  expect(await stale()).toEqual([])
  const p = await undo('k.pdf')
  expect(p.stays.join(' ')).toContain('ten sam plik wczytano już wcześniej')
  expect(await state()).toContainEqual(['PKO|11223344', '2026-04-08', 1])
  expect(await stale()).toEqual([])
  // cofnięcie pierwszego importu kwietnia przywraca stan sprzed obu
  await undo('k.pdf')
  expect(await state()).toContainEqual(['PKO|11223344', '2026-02-08', 2])
})

it('inny plik z tym samym stanem: podgląd ostrzega przed cofnięciem do starszego', async () => {
  await broken()
  await load(rep('k2.pdf', '2026-04-08', 1, 390, 291))
  const p = (await previewImportUndo((await entry('k2.pdf')).id))!
  expect(p.restore.join(' ')).toContain('starszy niż raport z 2026-04-08')
})

it('#314: wystarczy chwila raportu z dziennika – bez spisu walorów i przy wpisie o kilku rachunkach; zła data i cofnięty wpis się nie liczą', async () => {
  await broken()
  const entries = (await getMeta<any>('importJournal', { entries: [] })).entries, snaps = await db.snapshots.toArray()
  const want = [{ account: 'PKO|11223344', have: '2026-02-08', day: '2026-04-08' }]
  expect(staleStates(snaps, entries, {})).toEqual(want)
  expect(staleStates(snaps, entries.map((e: any) => ({ ...e, accounts: [...e.accounts, 'PKO|9'] })), {})).toEqual(want)
  expect(staleStates(snaps, entries.map((e: any) => ({ ...e, undone: '2026-05-01' })), {})).toEqual([])
  expect(staleStates(snaps, entries.map((e: any) => ({ ...e, report: e.report && [e.report[0], 'x'] })), {})).toEqual([])
})
