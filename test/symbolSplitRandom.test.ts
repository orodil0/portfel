/** #68 wariant B: losowe historie – rozdział i cofnięcie przywracają stan sprzed, podgląd równa się skutkowi (testy z odbioru PR, rozszerzone o poprawkę decyzji i trzeci walor). Dane fikcyjne. */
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
const pr=(asOf:string,a:Z,b:Z,noIsin=false)=>({account:'P|9',broker:'P',number:'9',asOf:asOf+'T12:00:00.000Z',cash:0,cashCurrency:'PLN',positions:[...(a?[{symbol:'ABC',quantity:a[0],value:a[0]*300,valueCurrency:'PLN',cost:a[0]*a[1],...(noIsin?{}:{isin:A})}]:[]),...(b?[{symbol:'ABC',quantity:b[0],value:b[0]*50,valueCurrency:'PLN',cost:b[0]*b[1],isin:B}]:[])]}) as any
const H2=async()=>(await model()).holdings.map(h=>[h.account,h.symbol,h.quantity,Math.round(h.cost)]).sort()
const O2=async()=>(await db.tx.toArray()).filter(t=>t.source==='opening'&&t.type==='BUY').map(t=>[t.extId,Math.round(t.quantity*1e6)/1e6,Math.round(t.price*1e4)/1e4,t.date.slice(0,10),t.note,t.handEdited??false]).sort()
it('I: poprawka decyzji zmieniająca identyfikator drugiego waloru',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',[20,200],[30,40])); await db.tx.add(op('P|9','2025-03-10','SELL',4,60,B)); await createOpening(['P|9']); await save(decision()); await save(decision({parts:[{id:'ABC~inny',name:'x',isins:[B]}]})); expect((await H2()).map(x=>x.slice(1))).toEqual([['ABC',20,4000],['ABC~inny',26,1040]]); await save(null); expect((await H2()).map(x=>x.slice(1))).toEqual([['ABC',46,4784]]) })
it('losowe: rozdział i natychmiastowe cofnięcie = stan sprzed; podgląd = skutek; po cofnięciu jeden wpis; ręczna poprawka zostaje',async()=>{
 const fs=await import('node:fs' as any); const bad:string[]=[]; let n1=0
 for(let s=1;s<=500;s++){ let x=s*7919; const r=()=>{x=(x*1103515245+12345)&0x7fffffff;return x/0x7fffffff}; r();r(); await Promise.all(db.tables.map(t=>t.clear())); await acc('P|9'); const log:string[]=[]; let on=false
  const z=():Z=>r()<0.25?null:[5+Math.floor(r()*30),20+Math.floor(r()*200)]
  for(let i=0;i<8;i++){ const k=r(), d=`2025-0${1+i}-10`
   if(k<0.3){ const a=z(),b=z(),ni=r()<0.2; await db.snapshots.put(pr(d,a,b,ni)); log.push(`raport ${a}/${b}${ni?' bezISIN':''}`) }
   else if(k<0.5){ const y=r()<0.5?A:B, t=r()<0.5?'SELL':'BUY'; await db.tx.add(op('P|9',d,t as any,1+Math.floor(r()*4),50+Math.floor(r()*100),r()<0.15?undefined:y)); log.push(t+(y===A?'A':'B')) }
   else if(k<0.62){ await createOpening(['P|9']); log.push('bilans') }
   else if(k<0.72){ const o=(await db.tx.toArray()).filter(t=>t.source==='opening'&&t.type==='BUY'); if(o.length){ const t=o[Math.floor(r()*o.length)]!; await db.tx.update(t.id!,{price:33,handEdited:true}); log.push('ręcznie '+t.extId) } }
   else if(k<0.8){ await db.snapshots.clear(); log.push('bez raportu') }
   else { const d=on?null:decision(); const p=await previewSymbolSplit('ABC',d); await saveSymbolSplit('ABC',d,p.print); on=!on; log.push(on?'ROZDZIAŁ':'COFNIĘCIE')
    const got=JSON.stringify(await H2()), want=JSON.stringify(p.holdings.after.map(h=>[h.account,h.symbol,h.quantity,Math.round(h.cost)]).sort()); if(got!==want) bad.push(`${s} PODGLĄD ${log.join('; ')}\n ${want}\n ${got}`)
    const oo=await O2(); if(new Set(oo.map(q=>q[0])).size!==oo.length||(!on&&oo.length>1)||(!on&&oo.some(q=>String(q[0]).includes('~')))) bad.push(`${s} WPISY ${log.join('; ')}\n ${JSON.stringify(oo)}`) }
   const b0=JSON.stringify([await H2(),await O2()]); await syncOpenings()
   if(k>=0.8&&JSON.stringify([await H2(),await O2()])!==b0) bad.push(`${s} SYNC PO ZMIANIE ${log.join('; ')}\n ${b0}\n ${JSON.stringify([await H2(),await O2()])}`)
   if(!on){ const b=JSON.stringify([await H2(),await O2()]); await save(decision()); await syncOpenings(); const mid=JSON.stringify([await H2(),await O2()]); await save(null); await syncOpenings(); const a=JSON.stringify([await H2(),await O2()]); n1++; if(a!==b){ bad.push(`${s} TAM I Z POWROTEM ${log.join('; ')}\n ${b}\n ${mid}\n ${a}`); break } }
  } }
 bad.sort((a,b)=>a.length-b.length); fs.writeFileSync('/tmp/split.txt',`prób tam-i-z-powrotem ${n1}, złe ${bad.length}\n`+bad.join('\n')); expect(bad).toEqual([]) },110000)

it('losowe z poprawką decyzji i trzecim walorem: dowolny ciąg decyzji zakończony cofnięciem = stan sprzed; podgląd = skutek', async () => {
  const C = 'FR0000000003', P3 = partId('ABC', C), isins = [A, B, C]
  const variants: SymbolSplit[] = [decision(), decision({ parts: [{ id: 'ABC~inny', name: 'x', isins: [B] }] }), decision({ parts: [{ id: P, name: 'drugi', isins: [B] }, { id: P3, name: 'trzeci', isins: [C] }] }),
    decision({ parts: [{ id: P3, name: 'trzeci', isins: [C] }] }), decision({ parts: [{ id: P, name: 'drugi', isins: [B, C] }] })]
  const report = (day: string, q: (Z)[]) => ({ account: 'P|9', broker: 'P', number: '9', asOf: `${day}T12:00:00.000Z`, cash: 0, cashCurrency: 'PLN',
    positions: q.flatMap((z, i) => (z ? [{ symbol: 'ABC', quantity: z[0], value: z[0] * (300 - 100 * i), valueCurrency: 'PLN', cost: z[0] * z[1], isin: isins[i] }] : [])) }) as any
  const bad: string[] = []
  let trips = 0
  for (let s = 1; s <= 120; s++) {
    let x = s * 104729; const r = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff }; r(); r()
    await Promise.all(db.tables.map(t => t.clear())); await acc('P|9')
    const log: string[] = []
    const z = (): Z => (r() < 0.3 ? null : [5 + Math.floor(r() * 30), 20 + Math.floor(r() * 200)])
    const apply = async (d: SymbolSplit | null, tag: string) => {
      const p = await previewSymbolSplit('ABC', d); await saveSymbolSplit('ABC', d, p.print); log.push(tag)
      const got = JSON.stringify(await H2()), want = JSON.stringify(p.holdings.after.map(h => [h.account, h.symbol, h.quantity, Math.round(h.cost)]).sort())
      if (got !== want) bad.push(`${s} PODGLĄD ${log.join('; ')}\n ${want}\n ${got}`)
      const oo = await O2()
      if (new Set(oo.map(q => q[0])).size !== oo.length || (!d && (oo.length > 1 || oo.some(q => String(q[0]).includes('~'))))) bad.push(`${s} WPISY ${log.join('; ')}\n ${JSON.stringify(oo)}`)
      const b0 = JSON.stringify([await H2(), await O2()]); await syncOpenings()
      if (JSON.stringify([await H2(), await O2()]) !== b0) bad.push(`${s} SYNC ${log.join('; ')}`)
    }
    for (let i = 0; i < 7; i++) {
      const k = r(), d = `2025-0${1 + i}-10`
      if (k < 0.35) { const q = [z(), z(), r() < 0.5 ? z() : null]; await db.snapshots.put(report(d, q)); log.push(`raport ${q.map(v => v ?? '-').join('/')}`) }
      else if (k < 0.55) { const y = isins[Math.floor(r() * 3)]!, t = r() < 0.5 ? 'SELL' : 'BUY'; await db.tx.add(op('P|9', d, t as any, 1 + Math.floor(r() * 4), 50 + Math.floor(r() * 100), r() < 0.15 ? undefined : y)); log.push(t + y.slice(0, 2)) }
      else if (k < 0.7) { await createOpening(['P|9']); log.push('bilans') }
      else if (k < 0.8) { const o = (await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY'); if (o.length) { const t = o[Math.floor(r() * o.length)]!; await db.tx.update(t.id!, { price: 33, handEdited: true }); log.push('ręcznie') } }
      else { await db.snapshots.clear(); log.push('bez raportu') }
      await syncOpenings()
      // z dowolnego stanu: jedna, dwie albo trzy kolejne decyzje (poprawki), potem cofnięcie
      const before = JSON.stringify([await H2(), await O2()])
      const steps = 1 + Math.floor(r() * 3)
      for (let j = 0; j < steps; j++) { const v = Math.floor(r() * variants.length); await apply(variants[v]!, `D${v}`) }
      await apply(null, 'COFNIĘCIE')
      trips++
      if (JSON.stringify([await H2(), await O2()]) !== before) { bad.push(`${s} TAM I Z POWROTEM ${log.join('; ')}\n ${before}\n ${JSON.stringify([await H2(), await O2()])}`); break }
    }
  }
  bad.sort((a, b) => a.length - b.length)
  expect(trips).toBeGreaterThan(500)
  expect(bad.slice(0, 5)).toEqual([])
}, 110000)
