/** #68 krok 1: dwa ISIN pod jednym symbolem znane tylko ze spisu walorów – pytanie bez wpływu na wycenę do czasu odpowiedzi. Dane fikcyjne. */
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
const pkoV=(name:string,days:[string,string][])=>text(name,['RAPORT WYCENY PORTFELA','Stan na: 2026-12-15 17:22:12','Rachunek inwestycyjny: 11223344','Data start: 01.01.2025 Data stop: 31.12.2025','Wycena za dni','Data wyceny Wycena Wycena Wycena zagranicznych Wycena całkowita',...days.map(([d,v])=>`${d} 0,00 PLN ${v} PLN 0,00 PLN ${v} PLN`)].join('\n'))
beforeEach(async()=>{await Promise.all(db.tables.map(t=>t.clear()))})
const man=async()=>{ await acc('Dom|A',{manual:true,currency:'PLN'}); await db.snapshots.put({account:'Dom|A',broker:'Dom',number:'A',asOf:'2026-03-20T12:00:00.000Z',positions:[],cash:10000,cashCurrency:'PLN'} as any) }
const loadO=async(f:File)=>{ const e:any=await importFile(f).catch((e:any)=>e); if(e instanceof ImportNeedsAccount) return importFile(f,{accounts:Object.fromEntries(e.unknown.map((u:any)=>[u.key,'Dom|A'])),seen:e.seen,existed:e.existed,opening:['Dom|A']}); return e }

const { loadIsinQuestions, saveIsinAnswer } = await import('../src/model')
const { exportAll, importAll, dataPrint } = await import('../src/db')
const { checkBackup } = await import('../src/core/backup')
const report = (day: string, isin: string, q: number) => text(`w${day}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', `ETFX ${q} 300,00 PLN ${Math.floor(q * 300 / 1000)} ${String(q * 300 % 1000).padStart(3, "0")},00 PLN`, `ISIN: ${isin}`, 'Koszt nabycia: 5 000,00 PLN'].join('\n'))
const A = 'IE0000000001', B = 'IE0000000002', C = 'IE0000000003'
const model = async () => buildModel(db, await readModelData())
const both = async () => { await load(report('2026-12-10', A, 10)); await load(report('2026-12-14', B, 20)) }

it('drugi ISIN tylko w spisie: jest pytanie, wycena bez zmian; „ten sam” chowa kartę, „dwa różne” wstrzymuje cenę, odpowiedź da się zmienić', async () => {
  await both()
  const before = await val()
  expect((await model()).conflicts.size).toBe(0)
  const [q] = await loadIsinQuestions()
  expect([q!.symbol, q!.isins, q!.pending, q!.sources.map(s => s.broker)]).toEqual(['ETFX', [A, B], true, ['PKO', 'PKO']])
  expect(await val()).toBe(before)
  await saveIsinAnswer(q!, false)
  expect((await loadIsinQuestions())[0]!.pending).toBe(false)
  expect((await model()).conflicts.size).toBe(0)
  await saveIsinAnswer(q!, true)
  expect((await model()).conflicts.get('ETFX')!.isins).toEqual([A, B])
  expect((await model()).holdings[0]!.ambiguous).toBe('price')
  await saveIsinAnswer(q!, false)
  expect((await model()).conflicts.size).toBe(0)
})
it('trzeci ISIN pyta ponownie, a wcześniejsze „dwa różne” działa dalej', async () => {
  await both(); await saveIsinAnswer((await loadIsinQuestions())[0]!, true)
  await load(report('2026-12-16', C, 5))
  const [q] = await loadIsinQuestions()
  expect([q!.pending, q!.isins]).toEqual([true, [A, B, C]])
  expect((await model()).conflicts.has('ETFX')).toBe(true)
})
it('kopia niesie odpowiedź, kopia bez sekcji się wczytuje, zła sekcja jest odrzucana; cofnięcie importu zabiera pytanie i skutek', async () => {
  await both()
  const plain = JSON.parse(JSON.stringify(await exportAll())), print = (await dataPrint()).digest
  expect(plain.instrumentAnswers).toBeUndefined()
  await saveIsinAnswer((await loadIsinQuestions())[0]!, true)
  expect((await dataPrint()).digest).not.toBe(print)
  const full = JSON.parse(JSON.stringify(await exportAll()))
  expect(checkBackup(full).answers).toBe(true)
  expect(() => checkBackup({ ...full, instrumentAnswers: { ETFX: { isins: ['x'], different: 'tak' } } })).toThrow(/ISIN/)
  await Promise.all(db.tables.map(t => t.clear())); await importAll(full)
  expect((await model()).conflicts.has('ETFX')).toBe(true)
  await importAll(plain)
  expect((await model()).conflicts.has('ETFX')).toBe(true)
  await undo('w2026-12-14.pdf')
  expect(await loadIsinQuestions()).toEqual([])
  expect((await model()).conflicts.size).toBe(0)
})
