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

/** Po cofnięciu importu: nieaktualne sprawy w „Do poprawy” i koszt przejęty z cofniętego raportu. Dane fikcyjne. */
const { exportAll, importAll } = await import('../src/db')
const { checkBackup } = await import('../src/core/backup')
const issues = async () => (await db.issues.toArray()).map(i => [i.level, i.status, i.history!.at(-1)!.why.startsWith('nieaktualne:')])
const roundtrip = async () => { const b = JSON.parse(JSON.stringify(await exportAll())); checkBackup(b); await Promise.all(db.tables.map(t => t.clear())); await importAll(b) }
const ROW = '2024-01-10;mBank;11112222;BUY;ALFA;5;50;PLN;3;\n'
const two = async () => { await load(csv('a.csv', DEP(1, 100)), 'X|1'); await load(csv('b.csv', DEP(1, 100) + DEP(2, 200)), 'X|1') }

it('uwaga o pliku, którego import cofnięto, zamyka się; podgląd ją zapowiada, kopia ją niesie, ponowne importy drugiego jej nie otwierają', async () => {
  await two(); await roundtrip()
  const e = (await importJournal()).find(x => x.file === 'a.csv')!, p = (await previewImportUndo(e.id))!
  expect(p.restore.join()).toContain('zamknięte jako nieaktualne: 1')
  await undoImport(e.id, p.print)
  expect(await issues()).toEqual([['warning', 'fixed', true]])
  for (let n = 0; n < 2; n++) { await load(csv('b.csv', DEP(1, 100) + DEP(2, 200)), 'X|1'); expect(await issues()).toEqual([['warning', 'fixed', true]]) }
})
it('uwaga znów prawdziwa (plik wczytany od nowa) otwiera się ponownie', async () => {
  await two(); await undo('a.csv')
  await Promise.all([db.tx.clear()]); await two()
  expect(await issues()).toEqual([['warning', 'open', false]])
})
it('cofnięcie późniejszego importu po zamknięciu sprawy zabiera też samą sprawę', async () => {
  await two(); await undo('a.csv'); await undo('b.csv')
  expect(await db.issues.count()).toBe(0)
})
it('decyzji użytkownika cofnięcie nie zmienia', async () => {
  await two(); const i = (await db.issues.toArray())[0]!
  await db.issues.update(i.id!, { status: 'ignored', history: [...i.history!, { at: new Date().toISOString(), status: 'ignored', why: 'pominięte' }] })
  await undo('a.csv')
  expect((await db.issues.toArray())[0]!.status).toBe('ignored')
})
it('„zapisana z pliku CSV” zamyka się po cofnięciu CSV, choć operacja zostaje', async () => {
  await acc('mBank|11112222'); await load(csv('c.csv', ROW)); await load(text('mb.csv', mh('11112222')))
  await undo('c.csv')
  expect([await issues(), await db.tx.count()]).toEqual([[['warning', 'fixed', true]], 1])
})
it('różnica z raportem zamyka się, gdy tego raportu już nie ma', async () => {
  await load(text('p.pdf', ['eMAKLER - Portfel', 'Nr rachunku BM - 11112222', 'Data - 31.12.2024', 'ALFA WWA-GPW 9 60,00 PLN 540,00 PLN'].join('\n'))); await load(text('mb.csv', mh('11112222')))
  const open = (await db.issues.toArray()).filter(i => i.level === 'mismatch' && i.status === 'open')
  expect(open.length).toBeGreaterThan(0)
  await undo('p.pdf')
  expect((await db.issues.toArray()).filter(i => i.level === 'mismatch' && i.status === 'open')).toEqual([])
})

const set = async () => (await import('./fixtures/importSet')).importSet()
const file = async (n: string) => (await set()).find(x => x.name === n)!
const cost = async () => (await db.snapshots.toArray()).map(s => s.positions.map(p => [p.cost, p.costCarried ?? false]))
for (const order of [['pko_instrumenty.pdf', 'pko_wycena.pdf'], ['pko_wycena.pdf', 'pko_instrumenty.pdf']]) it(`koszt z cofniętego raportu znika (kolejność ${order.join(', ')}), także po kopii`, async () => {
  for (const n of order) await load(await file(n))
  expect(await cost()).toEqual([[[5000, true]]])
  await roundtrip()
  await undo('pko_instrumenty.pdf')
  expect(await cost()).toEqual([[[null, false]]])
  await undo('pko_wycena.pdf')
  expect(await db.snapshots.count()).toBe(0)
})
it('koszt podany też przez inny wczytany raport zostaje, a koszt bez oznaczenia (starsze dane) się nie zmienia', async () => {
  const instr = await file('pko_instrumenty.pdf')
  const other = text('inny.pdf', ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', 'Stan na: 2026-12-13 17:00:00', 'Rynek kasowy', 'ETFX 20 300,00 PLN 6 000,00 PLN', 'ISIN: IE0000000001', 'Koszt nabycia: 5 000,00 PLN'].join('\n'))
  await load(await file('pko_wycena.pdf')); await load(instr); await load(other)
  await undo('pko_instrumenty.pdf')
  expect(await cost()).toEqual([[[5000, true]]])
  await undo('inny.pdf')
  expect(await cost()).toEqual([[[null, false]]])
  await Promise.all(db.tables.map(t => t.clear()))
  await load(await file('pko_wycena.pdf')); await load(instr)
  const s = (await db.snapshots.toArray())[0]!
  await db.snapshots.put({ ...s, positions: s.positions.map(({ costCarried: _c, ...p }) => p) })
  await undo('pko_instrumenty.pdf')
  expect((await cost())[0]![0]![0]).toBe(5000)
})

const open = async () => (await db.issues.where('status').equals('open').toArray()).length
it('cofnięcie ostatniego z dwóch importów nie otwiera z powrotem uwagi o cofniętym pliku', async () => {
  const c1 = csv('c1.csv', DEP(1, 100)), c2 = csv('c2.csv', DEP(1, 100) + DEP(2, 200))
  await load(c1, 'X|1'); await load(c2, 'X|1'); await load(c2, 'X|1')
  expect((await importJournal()).filter(e => e.file === 'c2.csv').length).toBe(2)
  await undo('c1.csv'); expect(await open()).toBe(0)
  await undo('c2.csv'); expect(await open()).toBe(0)
})
it('przywrócony pominięty raport odzyskuje też ceny papierów, których nowszy raport nie miał', async () => {
  const p = (n: string, day: string, ...rows: string[]) => text(n, ['eMAKLER - Portfel', 'Nr rachunku BM - 11112222', `Data - ${day}`, ...rows].join('\n'))
  const prices = async () => (await db.prices.toArray()).map(x => x.symbol).sort()
  await load(p('p1.pdf', '31.12.2024', 'ALFA WWA-GPW 9 60,00 PLN 540,00 PLN'))
  await load(p('p2.pdf', '30.12.2024', 'ALFA WWA-GPW 5 60,00 PLN 300,00 PLN', 'BETA WWA-GPW 8 50,00 PLN 400,00 PLN'))
  await undo('p1.pdf')
  expect(await prices()).toEqual(['ALFA', 'BETA'])
  await undo('p2.pdf')
  expect([await prices(), await db.snapshots.count()]).toEqual([[], 0])
})

const { openingChanges } = await import('../src/core/opening')
it('po przywróceniu starszego raportu wpis bilansu nie zostaje z datą późniejszą niż raport (chyba że datę wpisał użytkownik)', () => {
  const snap = { account: 'X|1', broker: 'X', number: '1', asOf: '2026-02-10T12:00:00.000Z', cash: 100, positions: [{ symbol: 'ALFA', name: 'ALFA', quantity: 50, price: 10, currency: 'PLN', value: 500, valueCurrency: 'PLN', cost: 500 }] }
  const row = (o: object) => ({ account: 'X|1', date: '2026-08-10T12:00:00.000Z', symbol: null, name: '', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'opening', ...o }) as any
  const tx = [row({ id: 1, type: 'BUY', symbol: 'ALFA', quantity: 17, price: 10, extId: 'opening:X|1:ALFA' }), row({ id: 2, type: 'DEPOSIT', amount: 5, extId: 'opening:X|1:gotówka' })]
  expect(openingChanges(snap, tx, false).update.map(u => [u.id, u.changes.date])).toEqual([[1, snap.asOf], [2, snap.asOf]])
  expect(openingChanges(snap, tx.map(t => ({ ...t, handEdited: true })), false).update.map(u => u.changes.date)).toEqual([undefined, undefined])
})
