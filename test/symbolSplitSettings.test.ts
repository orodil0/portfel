/** #68 wariant B, część 2: ustawienia rachunku i ceny po rozdziale – przypadki z odbioru PR i test losowy. Dane fikcyjne. */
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

type Z=[number,number]|null
const pr=(asOf:string,a:Z,b:Z,acct='P|9',cost=true)=>({account:acct,broker:acct.split('|')[0],number:acct.split('|')[1],asOf:asOf+'T12:00:00.000Z',cash:0,cashCurrency:'PLN',positions:[...(a?[{symbol:'ABC',quantity:a[0],value:a[0]*300,valueCurrency:'PLN',cost:cost?a[0]*a[1]:null,isin:A}]:[]),...(b?[{symbol:'ABC',quantity:b[0],value:b[0]*50,valueCurrency:'PLN',cost:cost?b[0]*b[1]:null,isin:B}]:[])]}) as any
const V=async()=>(await model()).holdings.map(h=>[h.account,h.symbol,h.quantity,Math.round(h.cost??-1),h.value===null?null:Math.round(h.value)]).sort()
const meta=async(k:string,v:any)=>db.meta.put({key:k,value:v})
it('J: rachunek tylko z B znany z raportu: koszt i data wpisane przez użytkownika zostają po rozdziale',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',null,[20,40],'P|9',false)); await meta('reportCosts',{'P|9§ABC':777}); await meta('reportDates',{'P|9§ABC':'2023-03-03'}); const b=await V(); expect(b[0]![3]).toBe(777); await save(decision()); expect((await V()).map(x=>x.slice(2))).toEqual(b.map(x=>x.slice(2))); await save(null); expect(await V()).toEqual(b) })
it('K: rachunek tylko z B, cena przypisana do rachunku zostaje',async()=>{ await acc('P|9'); await acc('M|1'); await db.snapshots.put(pr('2025-01-10',null,[20,40])); await db.snapshots.put(pr('2025-01-10',[5,200],null,'M|1')); await meta('accountPrices',{'P|9§ABC':{price:61,currency:'PLN',asOf:'2026-12-24T12:00:00.000Z',source:'ręcznie'},'M|1§ABC':{price:310,currency:'PLN',asOf:'2026-12-24T12:00:00.000Z',source:'ręcznie'}}); const b=await V(); await save(decision()); const s=await V(); expect(s.map(x=>[x[0],x[4]])).toEqual(b.map(x=>[x[0],x[4]])) })
it('M: po cofnięciu żadne ustawienie nie trzyma identyfikatora znikającego waloru',async()=>{ await two(); await save(decision({accounts:{'N|2':P}})); for(const k of ['classOverrides','okiOverrides','dividendSource']) await meta(k,{[P]:k==='classOverrides'?{region:'X'}:k==='dividendSource'?'PL':true}); await save(null); const left=(await db.meta.toArray()).filter(m=>JSON.stringify(m.value).includes('~')).map(m=>m.key); expect(left).toEqual([]) })
it('N: ustawienia symbolu, których nowy walor nie przejmuje, są wymienione w podglądzie',async()=>{ await two(); await db.tx.add(op('M|1','2025-05-10','DIVIDEND',0,0,B,{amount:100})); await meta('dividendSource',{ABC:'PL'}); await meta('classOverrides',{ABC:{region:'X'}}); const p=await previewSymbolSplit('ABC',decision({accounts:{'N|2':P}})); expect(p.notInherited).toEqual(['klasyfikacja','źródło dywidendy']); await saveSymbolSplit('ABC',decision({accounts:{'N|2':P}}),p.print); expect((await previewSymbolSplit('ABC',null)).notInherited).toEqual([]) })
it('losowe: rozdział i cofnięcie nie zmienia operacji, raportów, cen i ustawień; wartość z podglądu',async()=>{ const bad:string[]=[]
 for(let s=1;s<=120;s++){ let x=s*7919; const r=()=>{x=(x*1103515245+12345)&0x7fffffff;return x/0x7fffffff}; r();r(); await Promise.all(db.tables.map(t=>t.clear())); await acc('P|9'); await acc('M|1'); const z=():Z=>r()<0.3?null:[5+Math.floor(r()*30),20+Math.floor(r()*200)]
  for(const a of ['P|9','M|1']) if(r()<0.8) await db.snapshots.put(pr(`2025-0${1+Math.floor(r()*8)}-10`,z(),z(),a,r()<0.7))
  if(r()<0.7) await db.prices.put({symbol:'ABC',price:120,currency:'PLN',asOf:`2025-0${1+Math.floor(r()*8)}-10T12:00:00.000Z`,source:r()<0.5?'P':'ręcznie'} as any)
  for(const k of ['reportCosts','reportDates']) if(r()<0.3) await meta(k,{'P|9§ABC':k==='reportCosts'?500:'2023-03-03'})
  const dump=async()=>JSON.stringify([await db.tx.toArray(),await db.snapshots.toArray(),await db.prices.toArray(),(await db.meta.toArray()).filter(m=>m.key!=='fx'),await V()]); const b=await dump(); const q0=(await V()).reduce((a,h)=>a+(h[2] as number),0)
  await save(decision()); const q1=(await V()).reduce((a,h)=>a+(h[2] as number),0); if(q0!==q1) bad.push(`${s} ilość ${q0} ${q1}`); await save(null); if(await dump()!==b) bad.push(`${s} stan\n${b}\n${await dump()}`) }
 expect(bad.slice(0,3)).toEqual([]) },60000)
