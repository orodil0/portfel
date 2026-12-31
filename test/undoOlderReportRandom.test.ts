import 'fake-indexeddb/auto'
/** Losowo: po cofnięciu kolejnych importów stan i ceny są takie, jak po wczytaniu samych pozostałych plików. Dane fikcyjne. */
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

const { syncOpenings } = await import('../src/model') as any
const { ensureCostBasis } = await import('../src/costBasis')

const I = 'IE0000000001'
type R = [string, number, number | null] // ISIN, sztuki, koszt
const rep = (name: string, day: string, rows: R[], price: number, a = '11223344') => text(name, ['INSTRUMENTY FINANSOWE RAPORT', `Rachunek inwestycyjny: ${a}`, `Stan na: ${day} 17:00:00`, 'Rynek kasowy', ...rows.flatMap(([isin, q, c]) => [`ETFX ${q} ${price},00 PLN ${q * price},00 PLN`, ...(isin ? [`ISIN: ${isin}`] : []), ...(c !== null ? [`Koszt nabycia: ${c},00 PLN`] : [])])].join('\n'))
const app = async () => { await syncOpenings(); await ensureCostBasis() }
it('losowo', async () => {
  const bad: string[] = []; let steps = 0
  const now = async () => JSON.stringify([(await db.snapshots.toArray()).map((s: any) => [s.asOf, s.positions.map((p: any) => p.quantity)]), (await db.prices.toArray()).map((p: any) => [p.asOf, p.price])])
  for (let s = 1; s <= 400; s++) {
    let x = s * 104729; const r = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff }
    const n = 3 + Math.floor(r() * 3)
    const files = Array.from({ length: n }, (_, i) => ({ name: `f${i}.pdf`, day: `2026-0${i + 2}-09`, price: 100 + i, rows: [[I, r() < 0.8 ? 1 : 2, r() < 0.5 ? null : 100 + Math.floor(r() * 3)] as R] }))
    const mix = <T,>(a: T[]) => a.map(f => [r(), f] as const).sort((a, b) => a[0] - b[0]).map(f => f[1])
    const order = mix(files), put = async (fs: typeof files) => { await Promise.all(db.tables.map(t => t.clear())); for (const f of fs) { await load(rep(f.name, f.day, f.rows, f.price)); await app() } }
    const gone = mix(order).slice(0, 1 + Math.floor(r() * (n - 1))), want: string[] = []
    for (let i = 1; i <= gone.length; i++) { await put(order.filter(f => !gone.slice(0, i).includes(f))); want.push(await now()) }
    await put(order)
    for (let i = 0; i < gone.length; i++) { const u = await undo(gone[i]!.name); await app(); steps++
      const got = await now(); if (typeof u === 'string' || got !== want[i]) { bad.push(`${s}/${i} wczytane ${order.map(f => f.name + JSON.stringify(f.rows[0]!.slice(1)))} cofnięte ${gone.slice(0, i + 1).map(f => f.name)}\n jest ${got}\n ma być ${want[i]}`); break } }
  }
  console.log({ steps, bad: bad.length }, bad.slice(0, 4).join('\n'))
  expect(bad.length).toBe(0)
}, 200_000)
