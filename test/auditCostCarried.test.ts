import 'fake-indexeddb/auto'
/** Audyt #301: koszt przejęty przed #304 między różnymi ISIN trafia na listę do sprawdzenia. Dane fikcyjne. */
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
const { exportAll, importAll } = await import('../src/db')
const { performance } = await import('../src/core/performance')

const I = 'IE0000000001', J = 'DE0000000002', acc = 'PKO|11223344'
const rap = (day: string, val: number, isin: string, cost?: number) => text(`r${day}-${isin}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', `ETFX 1 ${val},00 PLN ${val},00 PLN`, `ISIN: ${isin}`, ...(cost ? [`Koszt nabycia: ${cost},00 PLN`] : [])].join('\n'))
const state = async () => { await syncOpenings(); await ensureCostBasis(); const m = await buildModel(db, await readModelData()); const [h] = m.holdings
  const p = performance(m.engine, m.tx, m.holdings, m.fx, () => true, undefined, m.reports, m.capital, m.capitalConfirmed)
  return { gain: h.gain, doubt: !!h.costUnchecked, total: !!p.unchecked } }
/** Stan sprzed #304: nowy papier (J) z kosztem 250 zł przejętym od poprzedniego (I). */
const legacy = async () => {
  await load(rap('2026-03-09', 300, I, 250))
  const next = rap('2026-04-09', 400, J)
  await load(next)
  await db.snapshots.toCollection().modify((s: any) => { s.positions[0].cost = 250; s.positions[0].costCarried = true })
  return next
}

it('dwa ISIN w spisie: koszt liczony jak dotąd, oznaczony; potwierdzenie zdejmuje znak i przechodzi przez kopię i ponowny import', async () => {
  const next = await legacy()
  expect(await state()).toEqual({ gain: 150, doubt: true, total: true })
  await saveReportCost(acc, 'ETFX', 250)
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
  await importAll(JSON.parse(JSON.stringify(await exportAll())))
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
  await load(next)
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
})
it('nowa kwota zastępuje przejętą, a usunięcie wraca do niej z oznaczeniem – nic nie ginie', async () => {
  await legacy()
  await saveReportCost(acc, 'ETFX', 390)
  expect(await state()).toEqual({ gain: 10, doubt: false, total: false })
  await saveReportCost(acc, 'ETFX', null)
  expect(await state()).toEqual({ gain: 150, doubt: true, total: true })
})
it('cofnięcie importu z przejętym kosztem wraca do raportu z własnym kosztem – nie ma czego sprawdzać', async () => {
  await load(rap('2026-03-09', 300, I, 250))
  const next = rap('2026-04-09', 400, I)
  await load(next)
  // drugi numer pod tym symbolem znany z innego pliku
  const reg = (await db.meta.get('instruments'))!.value as any
  await db.meta.put({ key: 'instruments', value: { ...reg, ETFX: [...reg.ETFX, { field: 'isin', from: 'operacja', value: J, broker: 'PKO', day: '2026-01-05', imports: ['x'] }] } })
  // #308: koszt przejęty przy zgodnym ISIN nie jest oznaczany, choć pod symbolem znamy drugi numer
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
  await undo(next.name)
  expect(await state()).toEqual({ gain: 50, doubt: false, total: false })
})
it('jeden ISIN w spisie albo odpowiedź „ten sam papier”: bez alarmu', async () => {
  await load(rap('2026-03-09', 300, I, 250))
  await load(rap('2026-04-09', 400, I))
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
  await Promise.all(db.tables.map(t => t.clear()))
  await legacy()
  await db.meta.put({ key: 'instrumentAnswers', value: { ETFX: { isins: [J, I].sort(), different: false } } })
  expect(await state()).toEqual({ gain: 150, doubt: false, total: false })
})
