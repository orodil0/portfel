/** #68 wariant B: walor sprzedany w całości, którego bieżący raport już nie pokazuje – rozdział nie może zostawić sprzedaży bez kosztu (przypadki z odbioru PR). Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.reject(new Error('x')) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db } = await import('../src/db')
const { buildModel, readModelData, syncOpenings, createOpening } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const { partId } = await import('../src/core/symbolSplit')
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
const save = async (d: SymbolSplit | null) => saveSymbolSplit('ABC', d, (await previewSymbolSplit('ABC', d)).print)
/** Stan bazy bez numerów wierszy – do porównań „jak przed”. */

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); n = 0 })

/** Jeden rachunek z dwoma walorami pod symbolem (ISIN w operacjach) i drugi rachunek bez ISIN. */

type Z=[number,number]|null
const pr=(asOf:string,a:Z,b:Z)=>({account:'P|9',broker:'P',number:'9',asOf:asOf+'T12:00:00.000Z',cash:0,cashCurrency:'PLN',positions:[...(a?[{symbol:'ABC',quantity:a[0],value:a[0]*300,valueCurrency:'PLN',cost:a[0]*a[1],isin:A}]:[]),...(b?[{symbol:'ABC',quantity:b[0],value:b[0]*50,valueCurrency:'PLN',cost:b[0]*b[1],isin:B}]:[])]}) as any
const O2=async()=>(await db.tx.toArray()).filter(t=>t.source==='opening'&&t.type==='BUY').map(t=>[t.extId,t.quantity,Math.round(t.price*100)/100,t.date.slice(0,10)]).sort()
const tax=async()=>{const p=(await model()).engine.pit38(2025) as any;return {income:p.income,uncosted:p.uncosted}}
const run=async(name:string,steps:()=>Promise<void>)=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',[20,200],[30,40])); await db.tx.add(op('P|9','2025-02-10','BUY',1,210,A)); await createOpening(['P|9']); await steps(); await syncOpenings(); const b=JSON.stringify([await O2(),await tax(),await rows()]); const p=await previewSymbolSplit('ABC',decision()); await save(decision()); await syncOpenings(); const s=[await O2(),await tax(),await rows(),'doSprawdzenia '+p.openingsToCheck]; await save(null); await syncOpenings(); const u=JSON.stringify([await O2(),await tax(),await rows()]); return {b,s,u} }
it('P: drugi walor sprzedany w całości, nowy raport go nie pokazuje',async()=>{ const r=await run('P',async()=>{ await db.tx.add(op('P|9','2025-03-10','SELL',30,60,B)); await db.snapshots.put(pr('2025-06-10',[21,200],null)) }); expect(r.u).toBe(r.b); expect((r.s[1] as any)).toEqual({income:600,uncosted:0}) })
it('Q: walor przy symbolu sprzedany w całości',async()=>{ const r=await run('Q',async()=>{ await db.tx.add(op('P|9','2025-03-10','SELL',21,310,A)); await db.snapshots.put(pr('2025-06-10',null,[30,40])) }); expect(r.u).toBe(r.b); expect((r.s[1] as any).uncosted).toBe(0) })
it('R: oba sprzedane w całości, raport bez symbolu',async()=>{ const r=await run('R',async()=>{ await db.tx.bulkAdd([op('P|9','2025-03-10','SELL',30,60,B),op('P|9','2025-03-11','SELL',21,310,A)]); await db.snapshots.put(pr('2025-06-10',null,null)) }); expect(r.u).toBe(r.b); expect((r.s[1] as any).uncosted).toBe(0) })
it('S: drugi walor sprzedany po raporcie, raport nadal pokazuje oba',async()=>{ const r=await run('S',async()=>{ await db.tx.add(op('P|9','2025-03-10','SELL',30,60,B)) }); expect(r.u).toBe(r.b); expect((r.s[1] as any)).toEqual({income:600,uncosted:0}) })
