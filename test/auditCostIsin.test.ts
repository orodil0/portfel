import 'fake-indexeddb/auto'
/** Audyt #301: koszt nie przechodzi między raportami z różnymi ISIN. Dane fikcyjne. */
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
const { ensureCostBasis } = await import('../src/costBasis')

const I = 'IE0000000001', J = 'DE0000000002'
const rap = (day: string, val: number, isin?: string, cost?: number) => text(`r${day}-${isin ?? ''}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', `ETFX 1 ${val},00 PLN ${val},00 PLN`, ...(isin ? [`ISIN: ${isin}`] : []), ...(cost ? [`Koszt nabycia: ${cost},00 PLN`] : [])].join('\n'))
const state = async () => { await syncOpenings(); await ensureCostBasis(); const m = await buildModel(db, await readModelData()); const [h] = m.holdings; return [h.value, h.gain] }
const costs = async () => (await db.snapshots.toArray()).flatMap(s => s.positions.map(p => [p.isin, p.cost]))

it('nowszy raport z innym ISIN nie dostaje cudzego kosztu, a cofnięcie przywraca poprzedni stan', async () => {
  await load(rap('2026-03-09', 300, I, 250))
  const next = rap('2026-04-09', 400, J)
  await load(next)
  expect(await state()).toEqual([400, null])
  expect(await costs()).toEqual([[J, null]])
  await undo(next.name)
  expect(await state()).toEqual([300, 50])
})
it('starszy raport wczytany po nowszym też nie przenosi kosztu', async () => {
  await load(rap('2026-04-09', 400, J))
  await load(rap('2026-03-09', 300, I, 250))
  expect(await costs()).toEqual([[J, null]])
})
it('ten sam ISIN i brak ISIN w jednym raporcie: koszt przechodzi jak dotąd', async () => {
  for (const isin of [I, undefined]) {
    await Promise.all(db.tables.map(t => t.clear()))
    await load(rap('2026-03-09', 300, I, 250))
    await load(rap('2026-04-09', 400, isin))
    expect(await state()).toEqual([400, 150])
  }
})
