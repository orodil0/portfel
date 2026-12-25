/** #68 wariant B: bilans otwarcia przy rozdziale i cofnięciu – przypadki z odbioru PR (rachunek z jednym walorem, bilans utworzony po rozdziale, ręczne poprawki). Dane fikcyjne. */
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

const pr=(asOf:string,a:[number,number]|null,b:[number,number]|null)=>({account:'P|9',broker:'P',number:'9',asOf:asOf+'T12:00:00.000Z',cash:0,cashCurrency:'PLN',positions:[...(a?[{symbol:'ABC',quantity:a[0],value:a[0]*300,valueCurrency:'PLN',cost:a[0]*a[1],isin:A}]:[]),...(b?[{symbol:'ABC',quantity:b[0],value:b[0]*50,valueCurrency:'PLN',cost:b[0]*b[1],isin:B}]:[])]}) as any
const H2=async()=>(await model()).holdings.map(h=>[h.symbol,h.quantity,Math.round(h.cost)]).sort()
const O2=async()=>(await db.tx.toArray()).filter(t=>t.source==='opening'&&t.type==='BUY').map(t=>[t.extId,t.quantity,Math.round(t.price*100)/100,t.date.slice(0,10)]).sort()
it('E: bilans utworzony PO rozdziale, potem cofnięcie = średnia obu',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',[20,200],[30,40])); await db.tx.add(op('P|9','2025-03-10','SELL',4,60,B)); await save(decision()); await createOpening(['P|9']); const inSplit=await H2(); await save(null); expect([inSplit,await H2(),await O2()]).toEqual([[['ABC',20,4000],[P,26,1040]],[['ABC',46,4784]],[['opening:P|9:ABC',50,104,'2025-01-10']]]) })
it('F: rachunek tylko z walorem A, nowszy raport z innym kosztem: rozdział nic na nim nie zmienia',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',[20,200],null)); await db.tx.add(op('P|9','2025-04-10','BUY',4,260,A)); await createOpening(['P|9']); await db.snapshots.put(pr('2025-06-10',[24,210],null)); await syncOpenings(); const b=await H2(); await save(decision()); expect(await H2()).toEqual(b); await save(null); expect(await H2()).toEqual(b) })
it('G: rachunek tylko z walorem B, nowszy raport z innym kosztem: koszt bez zmian, cofnięcie = stan sprzed',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',null,[20,40])); await db.tx.add(op('P|9','2025-04-10','BUY',4,60,B)); await createOpening(['P|9']); await db.snapshots.put(pr('2025-06-10',null,[24,45])); await syncOpenings(); const b=await H2(), o=await O2(); await save(decision()); const s=await H2(); await save(null); const u=await H2(), uo=await O2(); expect([s.map(x=>x.slice(1)),u,uo]).toEqual([b.map(x=>x.slice(1)),b,o]) })
it('H: rachunek tylko z B, bilans poprawiony ręcznie: poprawka przeżywa rozdział i cofnięcie',async()=>{ await acc('P|9'); await db.snapshots.put(pr('2025-01-10',null,[20,40])); await db.tx.add(op('P|9','2025-04-10','BUY',4,60,B)); await createOpening(['P|9']); const r=(await db.tx.toArray()).find(t=>t.extId==='opening:P|9:ABC')!; await db.tx.update(r.id!,{price:33,date:'2023-05-05T12:00:00.000Z',handEdited:true}); const b=await H2(), o=await O2(); const p=await previewSymbolSplit('ABC',decision()); await save(decision()); const s=await H2(); await save(null); expect([s.map(x=>x.slice(1)),await H2(),await O2()]).toEqual([b.map(x=>x.slice(1)),b,o]); void p })

const C = 'FR0000000003', P2 = partId('ABC', C)
it('ręczna zmiana wpisu już po rozdziale, potem cofnięcie: zmiana zostaje, wspólny wpis ma średnią ważoną', async () => {
  await acc('P|9'); await db.snapshots.put(pr('2025-01-10', [20, 200], [30, 40])); await db.tx.add(op('P|9', '2025-03-10', 'SELL', 4, 60, B)); await createOpening(['P|9'])
  await save(decision())
  const main = (await db.tx.toArray()).find(t => t.extId === 'opening:P|9:ABC')!
  await db.tx.update(main.id!, { price: 150, date: '2022-02-02T12:00:00.000Z', handEdited: true })
  await save(null)
  // 20 × 150 + 30 × 40 = 4200 za 50 sztuk; data użytkownika (najwcześniejsza) zostaje
  expect(await O2()).toEqual([['opening:P|9:ABC', 50, 84, '2022-02-02']])
  expect((await db.tx.get(main.id!))!.handEdited).toBe(true)
})

it('dwa wydzielone walory na rachunku bez waloru przy symbolu: po cofnięciu jeden wspólny wpis, bez powtórzonego identyfikatora', async () => {
  await acc('P|9')
  await db.snapshots.put({ account: 'P|9', broker: 'P', number: '9', asOf: '2025-01-10T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [
    { symbol: 'ABC', quantity: 30, value: 1500, valueCurrency: 'PLN', cost: 1200, isin: B }, { symbol: 'ABC', quantity: 10, value: 900, valueCurrency: 'PLN', cost: 800, isin: C }] } as any)
  await db.tx.add(op('P|9', '2025-03-10', 'SELL', 4, 60, B)); await createOpening(['P|9'])
  const before = [await H2(), await O2()]
  expect(before[1]).toEqual([['opening:P|9:ABC', 40, 50, '2025-01-10']])
  const d = decision({ parts: [{ id: P, name: 'drugi', isins: [B] }, { id: P2, name: 'trzeci', isins: [C] }] })
  await save(d)
  expect(await O2()).toEqual([[`opening:P|9:${P}`, 30, 40, '2025-01-10'], [`opening:P|9:${P2}`, 10, 80, '2025-01-10']])
  expect(await H2()).toEqual([[P, 26, 1040], [P2, 10, 800]])
  await save(null)
  expect([await H2(), await O2()]).toEqual(before)
  // to samo bez raportu przy cofnięciu
  await save(d); await db.snapshots.clear(); await save(null)
  expect(await O2()).toEqual(before[1])
})
