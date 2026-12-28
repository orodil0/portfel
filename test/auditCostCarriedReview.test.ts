import 'fake-indexeddb/auto'
/** Odbiór #307: kwota wpisana zamiast przejętej nie może po cichu ustąpić przejętej. Dane fikcyjne. */
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db } = await import('../src/db')
const { importFile, ImportNeedsAccount, ImportNeedsOverlap } = await import('../src/importer') as any
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
const text=(name:string,body:string)=>({name,size:body.length,lastModified:0,text:async()=>body,arrayBuffer:async()=>new TextEncoder().encode(body).buffer}) as unknown as File
async function load(f:File,to?:string,opt:any={}){ for(let i=0;i<4;i++){ try{return await importFile(f,opt)}catch(e:any){
  if(e instanceof ImportNeedsAccount) opt={...opt,accounts:Object.fromEntries(e.unknown.map((u:any)=>[u.key,to??u.key])),seen:e.seen,existed:e.existed}
  else if(e instanceof ImportNeedsOverlap) opt={...e.answers,overlap:{print:e.print,distinct:[]}}
  else throw e}} throw new Error('pytania') }
const undo=async(file:string)=>{ const e=(await importJournal()).find(x=>x.file===file&&!x.undone); if(!e) return 'BRAK WPISU'; const p=await previewImportUndo(e.id); if(!p) return 'nie da sie'; await undoImport(e.id,p.print); return {remove:p.remove,kept:p.kept,stays:p.stays,restore:p.restore,value:p.value} }
beforeEach(async()=>{await Promise.all(db.tables.map(t=>t.clear()))})

const { readModelData, buildModel, syncOpenings } = await import('../src/model') as any
const { ensureCostBasis, saveReportCost } = await import('../src/costBasis')

const I = 'IE0000000001', J = 'DE0000000002', acc = 'PKO|11223344'
const rap = (day: string, val: number, isin: string, cost?: number) => text(`r${day}-${isin}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', `ETFX 1 ${val},00 PLN ${val},00 PLN`, `ISIN: ${isin}`, ...(cost ? [`Koszt nabycia: ${cost},00 PLN`] : [])].join('\n'))
/** Stan sprzed #304: nowy papier (J) z kosztem 250 zł przejętym od poprzedniego (I). */
const legacy = async () => {
  await load(rap('2026-03-09', 300, I, 250))
  const next = rap('2026-04-09', 400, J)
  await load(next)
  await db.snapshots.toCollection().modify((s: any) => { s.positions[0].cost = 250; s.positions[0].costCarried = true })
  return next
}

const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const ID = `ETFX~${J}`
const DEC = { symbol: 'ETFX', parts: [{ id: ID, name: 'Drugi', isins: [J] }], accounts: {}, ops: {}, at: '2026-04-10T10:00:00.000Z' }
const cost = async () => { await syncOpenings(); await ensureCostBasis(); const m = await buildModel(db, await readModelData()); return m.holdings.map((h: any) => [h.symbol, h.costUnknown ? null : h.cost, !!h.costUnchecked]) }
const split = async (n: any) => { const e = await previewSymbolSplit('ETFX', n); await saveSymbolSplit('ETFX', n, e.print); const c = await cost(); expect(e.holdings.after.map((h: any) => h.cost)).toEqual(c.map((x: any) => x[1])); return c }
it('A: nowa kwota, potem odpowiedź „ten sam papier”: kwota zostaje', async () => {
  await legacy(); await saveReportCost(acc, 'ETFX', 390); expect(await cost()).toEqual([['ETFX', 390, false]])
  await db.meta.put({ key: 'instrumentAnswers', value: { ETFX: { isins: [J, I].sort(), different: false } } })
  expect(await cost()).toEqual([['ETFX', 390, false]])
})
it('B: nowa kwota, potem rozdział walorów: kwota zostaje', async () => {
  await legacy(); await saveReportCost(acc, 'ETFX', 390)
  expect(await split(DEC)).toEqual([[ID, 390, false]])
})
it('C: rozdział i cofnięcie: kwota zostaje', async () => {
  await legacy(); await saveReportCost(acc, 'ETFX', 390); await split(DEC)
  expect(await split(null)).toEqual([['ETFX', 390, false]])
})
it('D: nowa kwota, potem cofnięcie importu, z którego pochodził drugi ISIN: kwota zostaje', async () => {
  const first = await load(rap('2026-03-09', 300, I, 250)); void first
  const next = rap('2026-04-09', 400, J); await load(next)
  await db.snapshots.toCollection().modify((s: any) => { s.positions[0].cost = 250; s.positions[0].costCarried = true })
  await saveReportCost(acc, 'ETFX', 390); await cost()
  await undo(rap('2026-03-09', 300, I).name)
  expect((await cost())[0]![1]).toBe(390)
})
it('E: niesprawdzony przejęty koszt po rozdziale: nadal oznaczony', async () => {
  await legacy(); expect(await cost()).toEqual([['ETFX', 250, true]])
  expect(await split(DEC)).toEqual([[ID, 250, true]])
})

it('cofnięcie rozdziału przy dwóch obecnych walorach sumuje kwotę wpisaną zamiast przejętej', async () => {
  await db.accounts.put({ key: acc, broker: 'PKO', number: '11223344', label: 'PKO', wrapper: 'Zwykły' } as never)
  const pos = (isin: string, cost: number, extra: object = {}) => ({ symbol: 'ETFX', isin, name: 'ETFX', quantity: 1, price: 400, currency: 'PLN', value: 400, valueCurrency: 'PLN', cost, ...extra })
  await db.snapshots.put({ account: acc, broker: 'PKO', number: '11223344', asOf: '2026-04-09T15:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [pos(I, 100), pos(J, 250, { costCarried: true })] } as never)
  await split(DEC)
  await saveReportCost(acc, ID, 390)
  expect((await cost()).sort()).toEqual([['ETFX', 100, false], [ID, 390, false]].sort())
  expect(await split(null)).toEqual([['ETFX', 490, false]])
})
