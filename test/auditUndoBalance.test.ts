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

/** Odbiór #273/#274 (ff5ac4b): przypadki czerwone. Dane fikcyjne. Aplikacja po każdej zmianie danych woła syncOpenings (App.tsx). */
const { syncOpenings, createOpening } = await import('../src/model')
const previewVsEffect = async (file: string) => { const e = (await importJournal()).find(x => x.file === file && !x.undone)!, p = (await previewImportUndo(e.id))!; await undoImport(e.id, p.print); await syncOpenings(); return [p.value.after, await val()] }
it('A1. dwa pliki na rachunku z bilansem, cofnięcie drugiego: podgląd pokazuje wartość, która naprawdę będzie', async () => {
  await man(); await loadO(csv('a.csv', DEP(1, 500))); await syncOpenings(); await loadO(csv('b.csv', DEP(2, 300))); await syncOpenings()
  expect(await previewVsEffect('b.csv')).toEqual([10000, 10000])
})
it('A2. bilans należący do dwóch importów, cofnięcie jednego z nich', async () => {
  await man(); for (const f of [csv('a.csv', DEP(1, 500)), csv('b.csv', DEP(2, 300)), csv('c.csv', DEP(3, 200))]) { await loadO(f); await syncOpenings() }
  expect(await previewVsEffect('a.csv')).toEqual([10000, 10000]); expect(await previewVsEffect('c.csv')).toEqual([10000, 10000])
})
it('A3. bilans utworzony przyciskiem po imporcie', async () => {
  await man(); await load(csv('a.csv', DEP(1, 500)), 'Dom|A'); await load(csv('b.csv', DEP(2, 300))); await createOpening(['Dom|A'])
  expect(await previewVsEffect('a.csv')).toEqual([10000, 10000])
})
it('B. raport X, inny raport Y nadpisuje ten sam dzień, znów X: cofnięcie pierwszego X nie usuwa dnia, który podają późniejsze', async () => {
  const x = () => pkoV('x.pdf', [['31.12.2025', '999,00'], ['28.12.2025', '80,00']])
  await load(x()); await load(pkoV('y.pdf', [['31.12.2025', '110,00']])); await load(x())
  const first = (await importJournal()).filter(e => e.file === 'x.pdf').at(-1)!
  await undoImport(first.id, (await previewImportUndo(first.id))!.print)
  expect((await db.valuations.toArray()).map(v => [v.date, v.total])).toEqual([['2025-12-28', 80], ['2025-12-31', 999]])
})
it('B2. po X, Y, X cofnięcie OSTATNIEGO X zostawia wartość z Y, a cofnięcie wszystkich nie zostawia dni', async () => {
  const x = () => pkoV('x.pdf', [['31.12.2025', '999,00']])
  await load(x()); await load(pkoV('y.pdf', [['31.12.2025', '110,00']])); await load(x())
  await undo('x.pdf') // lista ma najnowsze na początku: to ostatni X
  expect((await db.valuations.toArray()).map(v => [v.date, v.total])).toEqual([['2025-12-31', 110]])
  await undo('y.pdf'); await undo('x.pdf')
  expect(await db.valuations.count()).toBe(0)
})
