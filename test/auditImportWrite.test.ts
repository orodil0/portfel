/** Zapis importu: zniknięty rachunek, przeniesione i zmienione operacje, CSV po pliku domu, zastąpienie starej historii XTB. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
declare const process: { env: Record<string, string> }
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('x') })
const { db, getMeta, setMeta } = await import('../src/db')
const { importFile, ImportNeedsAccount, ImportNeedsOverlap } = await import('../src/importer') as any
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
const { saveEdit } = await import('../src/views/Transactions')
const { buildModel, readModelData } = await import('../src/model')
const { performance: perf } = await import('../src/core/performance')
const text=(name:string,body:string)=>({name,size:body.length,lastModified:0,text:async()=>body,arrayBuffer:async()=>new TextEncoder().encode(body).buffer}) as unknown as File
const H='data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const DEP=(d:number,a:number,acc='X;1')=>`2026-03-${String(d).padStart(2,'0')};${acc};DEPOSIT;;;;PLN;;${a}\n`
const BUY=(d:number,q:number,p:number,acc='X;1')=>`2026-03-${String(d).padStart(2,'0')};${acc};BUY;ALFA;${q};${p};PLN;;\n`
const csv=(n:string,b:string)=>text(n,H+b)
async function load(f:File,to?:string,opt:any={}){ for(let i=0;i<4;i++){ try{return await importFile(f,opt)}catch(e:any){
  if(e instanceof ImportNeedsAccount) opt={...opt,accounts:Object.fromEntries(e.unknown.map((u:any)=>[u.key,to??u.key])),seen:e.seen,existed:e.existed}
  else if(e instanceof ImportNeedsOverlap) opt={...e.answers,overlap:{print:e.print,distinct:[]}}
  else throw e}} throw new Error('pytania') }
const undo=async(file:string)=>{ const e=(await importJournal()).find(x=>x.file===file&&!x.undone); if(!e) return 'BRAK WPISU'; const p=await previewImportUndo(e.id); if(!p) return 'nie da sie'; await undoImport(e.id,p.print); return {remove:p.remove,kept:p.kept,stays:p.stays,restore:p.restore,value:p.value} }
const acc=(key:string,extra:any={})=>db.accounts.put({key,broker:key.split('|')[0],number:key.split('|')[1],label:key,wrapper:'Zwykły',...extra} as any)
const val=async()=>{const m=await buildModel(db,await readModelData());return perf(m.engine,m.tx,m.holdings,m.fx,()=>true,new Date().toISOString(),m.reports,m.capital,m.capitalConfirmed).endValue}
const txs=async()=>(await db.tx.toArray()).map(t=>[t.account,t.type,t.quantity||t.amount,t.source,t.imports?.length,t.handEdited??0])
const mh=(n:string)=>`mBank S.A.\n\neMAKLER - Historia transakcji\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n${n}\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\nCzas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta\n10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN\n`
const pkoW=(day:string,q:number)=>text(`w${day}.pdf`,[`INSTRUMENTY FINANSOWE RAPORT`,'Rachunek inwestycyjny: 11223344',`Stan na: ${day} 17:00:00`,'Rynek kasowy',`ETFX ${q} 300,00 PLN ${q*300},00 PLN`,'ISIN: IE0000000001','Koszt nabycia: 5 000,00 PLN'].join('\n'))
const pkoV=(name:string,days:[string,string][])=>text(name,['RAPORT WYCENY PORTFELA','Stan na: 2026-12-15 17:22:12','Rachunek inwestycyjny: 11223344','Data start: 01.01.2025 Data stop: 31.12.2025','Wycena za dni','Data wyceny Wycena Wycena Wycena zagranicznych Wycena całkowita',...days.map(([d,v])=>`${d} 326,22 PLN ${v} PLN 0,00 PLN ${v} PLN`)].join('\n'))
beforeEach(async()=>{await Promise.all(db.tables.map(t=>t.clear()))})
const man=async()=>{ await acc('Dom|A',{manual:true,currency:'PLN'}); await db.snapshots.put({account:'Dom|A',broker:'Dom',number:'A',asOf:'2026-03-20T12:00:00.000Z',positions:[],cash:10000,cashCurrency:'PLN'} as any) }
const loadO=async(f:File)=>{ const e:any=await importFile(f).catch((e:any)=>e); if(e instanceof ImportNeedsAccount) return importFile(f,{accounts:Object.fromEntries(e.unknown.map((u:any)=>[u.key,'Dom|A'])),seen:e.seen,existed:e.existed,opening:['Dom|A']}); return e }

const MB = 'mBank|11112222', ROW = '2024-01-10;mBank;11112222;BUY;ALFA;5;50;PLN;3;\n'
it('3. wskazany rachunek usunięto przed odpowiedzią: nic nie trafia na inny rachunek', async () => {
  await acc('Dom|A', { manual: true }); const f = csv('a.csv', DEP(1, 500)), q: any = await importFile(f).catch((e: any) => e)
  await db.accounts.delete('Dom|A')
  await importFile(f, { accounts: { 'X|1': 'Dom|A' }, seen: q.seen, existed: q.existed }).catch(() => {})
  expect(await db.tx.count()).toBe(0)
})
it('5. operacja przeniesiona ręcznie na inny rachunek nie blokuje kolejnego eksportu', async () => {
  await acc('Dom|R2', { manual: true }); await load(text('mb.csv', mh('11112222'))); const o = (await db.tx.toArray())[0]!
  await saveEdit(o.id!, o, o, { ...o, account: 'Dom|R2' })
  await load(text('mb2.csv', mh('11112222') + '11.02.2024 10:00:00;ALFA;WWA-GPW;K;7;50,00;PLN;3,00;PLN;350,00;PLN\n'))
  expect((await db.tx.toArray()).map(t => [t.account, t.quantity])).toEqual([['Dom|R2', 5], [MB, 7]])
})
it('6. zmieniona operacja została po cofnięciu na rachunku ręcznym: import na osobny rachunek pyta, zanim ją podwoi', async () => {
  await acc('Dom|A', { manual: true }); await load(csv('a.csv', DEP(1, 500)), 'Dom|A'); const o = (await db.tx.toArray())[0]!
  await saveEdit(o.id!, o, o, { ...o, note: 'x' }); await undo('a.csv')
  const q: any = await importFile(csv('a.csv', DEP(1, 500))).catch((e: any) => e)
  expect(q.unknown[0].left).toHaveLength(1)
})
it('7. własny CSV z operacją zapisaną wcześniej z pliku domu pyta o zbieżne (jak w odwrotnej kolejności)', async () => {
  await load(text('mb.csv', mh('11112222'))); await importFile(csv('c.csv', ROW)).catch(() => {})
  expect(await db.tx.count()).toBe(1)
})
it('8. zastąpienie starej historii XTB nie gubi po cichu ręcznych poprawek (pytanie albo przeniesienie)', async () => {
  const { importSet } = await import('./fixtures/importSet')
  const file = () => importSet().find(f => f.name === 'PLN_11111111.xlsx')!
  await importFile(file()); const orig = await db.tx.toArray(); await Promise.all(db.tables.map(t => t.clear())); await acc('XTB|11111111')
  await db.tx.bulkAdd(orig.map(({ id: _i, imports: _m, ...t }, k) => ({ ...t, extId: `v01:${k}`, ...(k === 1 ? { note: 'moja notatka' } : {}) })))
  const b = (await db.tx.toArray()).filter(t => t.type === 'BUY')[1]!
  await setMeta('txEdits', { [b.extId!]: { price: 240 } })
  const asked = await importFile(file()).then(() => false, (e: any) => e.constructor.name === 'ImportNeedsDecision')
  const now = await db.tx.toArray(), edits = await getMeta<Record<string, any>>('txEdits', {})
  expect(asked || (now.some(t => t.note === 'moja notatka') && now.some(t => t.extId && edits[t.extId]?.price === 240))).toBe(true)
})

it('6b. po cofnięciu i zmianie rachunku operacja dopisana z innego rachunku trafia na listę do decyzji (meta importUndone)', async () => {
  await acc('Dom|A', { manual: true }); await load(csv('a.csv', DEP(1, 500)), 'Dom|A'); const o = (await db.tx.toArray())[0]!
  await saveEdit(o.id!, o, o, { ...o, note: 'x' }); await undo('a.csv')
  expect(await getMeta<any>('importUndone', {})).toEqual({ 'X|1': { to: ['Dom|A'] } })
})

const two = (acc2: string) => H + `2024-01-10;mBank;11112222;BUY;ALFA;5;50;PLN;3;\n2024-01-10;mBank;${acc2};BUY;ALFA;5;50;PLN;3;\n`
it('7b. CSV z dwóch rachunków: pytanie podaje rachunek przy wierszu; ponowny import nie pyta; po cofnięciu pliku domu wiersz wraca', async () => {
  await load(text('mb.csv', mh('11112222'))); await load(text('mbB.csv', mh('33334444')))
  const f = text('c.csv', two('33334444'))
  const q: any = await importFile(f).catch((e: any) => e)
  expect([q.constructor.name, q.house, q.rows.map((r: any) => r.account).length]).toEqual(['ImportNeedsOverlap', true, 2])
  expect(new Set(q.rows.map((r: any) => r.account)).size).toBe(2)
  await load(f)
  expect(await db.tx.count()).toBe(2)
  await importFile(f)
  expect(await db.tx.count()).toBe(2)
  await undo('mb.csv')
  // operację potwierdza też CSV, więc zostaje; po cofnięciu obu znika
  expect(await db.tx.count()).toBe(2)
  await undo('c.csv')
  expect(await db.tx.count()).toBe(1)
  await load(f)
  expect(await db.tx.count()).toBe(2)
})
it('7c. wpis ręczny o tej samej treści nie wywołuje pytania', async () => {
  await acc(MB)
  await db.tx.add({ account: MB, date: '2024-01-10T12:00:00.000Z', type: 'BUY', symbol: 'ALFA', quantity: 5, price: 50, currency: 'PLN', fee: 3, amount: 0, source: 'manual' } as any)
  await importFile(csv('c.csv', ROW))
  expect(await db.tx.count()).toBe(2)
})
