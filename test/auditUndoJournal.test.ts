/** Cofanie importu: potwierdzenia pominiętych wierszy, wspólne raporty i wyceny, bilans otwarcia i starsze ręczne edycje (#267). Dane fikcyjne. */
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

const MB = 'mBank|11112222', ROW = '2024-01-10;mBank;11112222;BUY;ALFA;5;50;PLN;3;\n'
it('1. cofnięcie CSV nie usuwa operacji, którą zawiera też późniejszy plik domu (wiersz pominięty jako zbieżny)', async () => {
  await acc(MB); await load(csv('c.csv', ROW)); await load(text('mb.csv', mh('11112222')))
  await undo('c.csv')
  expect(await db.tx.count()).toBe(1)
})
it('2a. cofnięcie raportu nie usuwa wycen dziennych, które podaje też inny wczytany raport', async () => {
  await load(pkoV('v1.pdf', [['30.12.2025', '100,00'], ['31.12.2025', '110,00']])); await load(pkoV('v2.pdf', [['31.12.2025', '110,00'], ['30.12.2025', '100,00'], ['29.12.2025', '90,00']]))
  await undo('v1.pdf')
  expect((await db.valuations.toArray()).map(v => v.date)).toEqual(['2025-12-29', '2025-12-30', '2025-12-31'])
})
it('2b. cofnięcie nowszego raportu przywraca starszy, wczytany po nim, i zostawia rachunek', async () => {
  await load(pkoW('2026-12-14', 20)); await load(pkoW('2026-12-10', 10))
  await undo('w2026-12-14.pdf')
  expect(await db.accounts.count()).toBe(1)
  expect((await db.snapshots.toArray()).map(x => x.asOf.slice(0, 10))).toEqual(['2026-12-10'])
})
it('4. cofnięcie pierwszego z dwóch plików dopisanych do rachunku ręcznego nie zabiera bilansu otwarcia', async () => {
  await man(); await loadO(csv('a.csv', DEP(1, 500))); await loadO(csv('b.csv', DEP(2, 300)))
  await undo('a.csv')
  expect(await val()).toBeGreaterThanOrEqual(10000)
})
const journal = async () => (await getMeta<any>('importJournal', { entries: [] })).entries as any[]
const latest = async (file: string) => (await importJournal()).find(x => x.file === file && !x.undone)!
const preview = async (file: string, keep?: number[]) => (await previewImportUndo((await latest(file)).id, keep))!
const days = async () => (await db.valuations.toArray()).map(v => v.date).sort()

it('1b. CSV, potem plik XTB z tą samą operacją: cofnięcie CSV jej nie usuwa', async () => {
  const { importSet } = await import('./fixtures/importSet')
  const file = () => importSet().find(f => f.name === 'PLN_11111111.xlsx')!
  await load(file()); const b = (await db.tx.toArray()).find(t => t.type === 'BUY')!
  await Promise.all(db.tables.map(t => t.clear())); await acc('XTB|11111111')
  await load(csv('c.csv', `${b.date.slice(0, 10)};XTB;11111111;BUY;${b.symbol};${b.quantity};${b.price};${b.currency};${b.fee};\n`))
  await load(file()); const n = await db.tx.count()
  await undo('c.csv')
  expect(await db.tx.count()).toBe(n)
})

const two = [['30.12.2025', '100,00'], ['31.12.2025', '110,00']] as [string, string][]
it('2a. ten sam plik drugi raz nie zostawia śladu, a inny z identycznymi wierszami dostaje pozycję; podgląd nie liczy wierszy bez zmian', async () => {
  await load(pkoV('v1.pdf', two)); await load(pkoV('v1.pdf', two))
  expect(await journal()).toHaveLength(1)
  await load(pkoV('v2.pdf', [...two].reverse()))
  expect(await journal()).toHaveLength(2)
  expect((await journal())[1].echo).toHaveLength(2)
  const p = await preview('v1.pdf')
  expect(p.restore.join()).not.toContain('wyceny dzienne')
  await undo('v1.pdf')
  expect(await days()).toEqual(['2025-12-30', '2025-12-31'])
  await undo('v2.pdf')
  expect(await days()).toEqual([])
  expect(await db.accounts.count()).toBe(0)
})
it('2a. trzy pliki w dowolnej kolejności cofania: dane zostają, dopóki zostaje choć jeden z nich', async () => {
  for (const order of [['a', 'b', 'c'], ['b', 'a', 'c'], ['c', 'b', 'a'], ['b', 'c', 'a']]) {
    await Promise.all(db.tables.map(t => t.clear()))
    await load(pkoV('a.pdf', two)); await load(pkoV('b.pdf', [...two].reverse())); await load(pkoV('c.pdf', [...two, ['29.12.2025', '90,00']]))
    for (const [i, n] of order.entries()) { await undo(`${n}.pdf`); if (i < 2) expect((await days()).filter(d => d > '2025-12-29')).toHaveLength(2) }
    expect([order, await days(), await db.accounts.count()]).toEqual([order, [], 0])
  }
})
it('2a. rok wycen powtórzony w drugim pliku kosztuje w dzienniku tylko klucze i skróty', async () => {
  const year = Array.from({ length: 250 }, (_, i) => [`${String(i % 28 + 1).padStart(2, '0')}.${String(Math.floor(i / 28) + 1).padStart(2, '0')}.2025`, '100,00'] as [string, string])
  await load(pkoV('v1.pdf', year)); await load(pkoV('v2.pdf', [...year, ['30.12.2025', '1,00']]))
  expect(JSON.stringify((await journal())[1].echo).length).toBeLessThan(25_000)
})
it('2b. z dwóch pominiętych wraca najnowszy, a cofnięcie pominiętego zabiera jego zapas; rachunek zostaje do końca', async () => {
  await load(pkoW('2026-12-14', 20)); await load(pkoW('2026-12-10', 10)); await load(pkoW('2026-12-12', 12))
  expect((await db.snapshots.toArray())[0]!.asOf.slice(0, 10)).toBe('2026-12-14')
  const { validBackupJournal } = { validBackupJournal: (await import('../src/core/importJournal')).validJournal }
  const j = await getMeta<any>('importJournal', null)
  expect(validBackupJournal(j)).toBe(true)
  expect(validBackupJournal({ ...j, entries: j.entries.map((e: any) => ({ ...e, shadow: e.shadow?.map((s: any) => ({ ...s, key: 'inny|1' })) })) })).toBe(false)
  await undo('w2026-12-14.pdf')
  expect((await db.snapshots.toArray())[0]!.asOf.slice(0, 10)).toBe('2026-12-12')
  await undo('w2026-12-12.pdf')
  expect((await db.snapshots.toArray())[0]!.asOf.slice(0, 10)).toBe('2026-12-10')
  expect(await db.accounts.count()).toBe(1)
  await undo('w2026-12-10.pdf')
  expect(await db.accounts.count() + await db.snapshots.count()).toBe(0)
})
it('2b. cofnięty najpierw starszy raport nie wraca po cofnięciu nowszego', async () => {
  await load(pkoW('2026-12-14', 20)); await load(pkoW('2026-12-10', 10))
  await undo('w2026-12-10.pdf')
  expect((await db.snapshots.toArray())[0]!.asOf.slice(0, 10)).toBe('2026-12-14')
  await undo('w2026-12-14.pdf')
  expect(await db.snapshots.count() + await db.accounts.count()).toBe(0)
})

/** Pozycja dziennika sprzed oznaczania edycji i operacja zmieniona wtedy wprost w wierszu. */
const older = async () => { const j = await getMeta<any>('importJournal', null); await setMeta('importJournal', { ...j, entries: j.entries.map(({ marked: _m, ...e }: any) => e) }) }
it('#267: starszy import CSV – operacja zmieniona (10 → 7, także przeniesiona) domyślnie zostaje, także po kopii', async () => {
  for (const account of ['X|1', 'Dom|R2']) {
    await Promise.all(db.tables.map(t => t.clear()))
    await load(csv('a.csv', BUY(1, 10, 5) + DEP(2, 100))); await older(); await acc('Dom|R2', { manual: true })
    const b = (await db.tx.toArray()).find(t => t.type === 'BUY')!
    await db.tx.update(b.id!, { quantity: 7, account })
    const { exportAll, importAll } = await import('../src/db')
    const { checkBackup } = await import('../src/core/backup')
    const backup = JSON.parse(JSON.stringify(await exportAll()))
    expect(checkBackup(backup).journal).toBe(true)
    await importAll(backup)
    const p = await preview('a.csv')
    expect([p.remove, p.check!.length, p.check!.filter(c => c.keep).length]).toEqual([1, 2, 1])
    await undoImport((await latest('a.csv')).id, p.print)
    expect((await db.tx.toArray()).map(t => [t.account, t.quantity])).toEqual([[account, 7]])
  }
})
it('#267: starszy import z pliku domu – lista i wybór wchodzą do odcisku planu; nowy import listy nie pokazuje', async () => {
  await load(text('mb.csv', mh('11112222')))
  expect((await preview('mb.csv')).check).toBeUndefined()
  await older()
  const all = await preview('mb.csv')
  expect([all.remove, all.check!.map(c => c.keep)]).toEqual([1, [false]])
  const kept = await preview('mb.csv', [all.check![0]!.id])
  expect(kept.remove).toBe(0)
  expect(kept.print).not.toBe(all.print)
  await expect(undoImport((await latest('mb.csv')).id, kept.print)).rejects.toThrow()
  await undoImport((await latest('mb.csv')).id, kept.print, [all.check![0]!.id])
  expect(await db.tx.count()).toBe(1)
})
