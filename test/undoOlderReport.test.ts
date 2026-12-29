import 'fake-indexeddb/auto'
/** Cofnięcie importu uzupełnionego starszym raportem nie zamienia najnowszego raportu na starszy. Dane fikcyjne. */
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

const I = 'IE0000000001'
type R = [string, number, number | null] // ISIN, sztuki, koszt
const rep = (name: string, day: string, price: number, rows: R[]) => text(name, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', ...rows.flatMap(([isin, q, c]) => [`ETFX ${q} ${price},00 PLN ${q * price},00 PLN`, `ISIN: ${isin}`, ...(c !== null ? [`Koszt nabycia: ${c},00 PLN`] : [])])].join('\n'))
const app = async () => { await syncOpenings(); await ensureCostBasis() }
const marzec = () => rep('marzec.pdf', '2026-03-09', 110, [[I, 2, null]])
const luty = (name = 'luty.pdf', day = '2026-02-09') => rep(name, day, 100, [[I, 2, 250]])
const kwiecien = () => rep('kwiecien.pdf', '2026-04-09', 120, [[I, 1, 70]])
const load1 = async (...files: File[]) => { for (const f of files) { await load(f); await app() } }
const now = async () => {
  await buildModel(db, await readModelData())
  return [(await db.snapshots.toArray()).map(s => [s.asOf.slice(0, 10), s.positions[0]!.quantity, s.positions[0]!.cost]), (await db.prices.toArray()).map(p => [p.asOf.slice(0, 10), p.price])]
}
const april = [[['2026-04-09', 1, 70]], [['2026-04-09', 120]]]

it('cofnięcie importu uzupełnionego starszym raportem nie zabiera nowszego stanu ani ceny', async () => {
  await load1(marzec(), luty(), kwiecien())
  await undo('marzec.pdf'); await app()
  expect(await now()).toEqual(april)
  // cofnięcie kwietnia wraca do lutego, nie do cofniętego marca
  await undo('kwiecien.pdf'); await app()
  expect(await now()).toEqual([[['2026-02-09', 2, 250]], [['2026-02-09', 100]]])
  await undo('luty.pdf'); await app()
  expect(await now()).toEqual([[], []])
})

it('dwa starsze raporty w łańcuchu: nadal zostaje najnowszy', async () => {
  await load1(marzec(), luty(), luty('styczen.pdf', '2026-01-09'), kwiecien())
  await undo('marzec.pdf'); await app()
  expect(await now()).toEqual(april)
  await undo('luty.pdf'); await app()
  expect(await now()).toEqual(april)
})

it('bez nowszego raportu cofnięcie zostawia sam starszy', async () => {
  await load1(marzec(), luty())
  await undo('marzec.pdf'); await app()
  expect(await now()).toEqual([[['2026-02-09', 2, 250]], [['2026-02-09', 100]]])
})
