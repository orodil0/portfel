import 'fake-indexeddb/auto'
/** Audyt #308 i #309: koszt przechodzi jeden do jednego, a cofnięcie nie potwierdza go kwotą innego papieru. Dane fikcyjne. */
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

const { buildModel, readModelData, syncOpenings } = await import('../src/model') as any
const { ensureCostBasis } = await import('../src/costBasis')

const I = 'IE0000000001', J = 'DE0000000002'
const W = (val: number, isin?: string, cost?: number, q = 1) => [`ETFX ${q} ${(val / q).toFixed(2).replace('.', ',')} PLN ${val},00 PLN`, ...(isin ? [`ISIN: ${isin}`] : []), ...(cost !== undefined ? [`Koszt nabycia: ${cost},00 PLN`] : [])]
const rep = (day: string, name: string, ...w: string[][]) => text(`${name}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', `Stan na: ${day} 17:00:00`, 'Rynek kasowy', ...w.flat()].join('\n'))
const view = async () => { await syncOpenings(); await ensureCostBasis(); const [h] = (await buildModel(db, await readModelData())).holdings; return [h.gain, !!h.costUnchecked] }
const costs = async () => (await db.snapshots.toArray()).flatMap(s => s.positions.map(p => p.cost)).sort()
const wipe = () => Promise.all(db.tables.map(t => t.clear()))
const A = W(300, I, 250), B = W(200, J, 70)

it('#308: dwa wiersze bez ISIN albo jeden na dwa źródła – koszt nieznany, niezależnie od kolejności', async () => {
  for (const march of [[A, B], [B, A], [A, W(200, J)]]) for (const april of [[W(400), W(150)], [W(400)]]) {
    await wipe(); await load(rep('2026-03-09', 'm', ...march)); await load(rep('2026-04-09', 'k', ...april))
    expect((await costs()).every(c => c === null)).toBe(true)
  }
})
it('#308/#318: zgodny ISIN dostaje swój koszt; wiersz bez numeru nie dostaje kosztu przez eliminację, gdy raport ma dwa papiery', async () => {
  for (const march of [[A, B], [B, A]]) for (const april of [[W(400, I), W(150)], [W(150), W(400, I)]]) {
    await wipe(); await load(rep('2026-03-09', 'm', ...march)); await load(rep('2026-04-09', 'k', ...april))
    expect(await costs()).toEqual([250, null])
  }
})
it('#308: źródło z inną liczbą sztuk nie konkuruje; koszt przy zgodnym ISIN nie jest oznaczany', async () => {
  await load(rep('2026-03-09', 'm', A, W(400, J, 140, 2))); await load(rep('2026-04-09', 'k', W(400, I)))
  expect(await view()).toEqual([150, false])
})

/** Luty z innym albo nieznanym papierem, marzec z I, kwiecień bez kosztu; potem cofnięcie marca. */
const undone = async (isin: string | undefined, cost: number) => {
  await load(rep('2026-02-09', 'l', W(280, isin, cost))); await load(rep('2026-03-09', 'm', W(300, I, 250))); await load(rep('2026-04-09', 'k', W(400, I)))
  return await undo('m.pdf') as { restore: string[] }
}
it('#309: ta sama kwota innego ISIN nie podtrzymuje kosztu i podgląd to mówi', async () => {
  const p = await undone(J, 250)
  expect(p.restore.join(' ')).toContain('przejęty z tego raportu zostanie usunięty: ETFX')
  expect((await view())[0]).toBe(null)
})
it('#309: ten sam ISIN podtrzymuje koszt', async () => {
  const p = await undone(I, 250)
  expect(p.restore.join(' ')).not.toContain('koszt nabycia')
  expect(await view()).toEqual([150, false])
})
it('#309: źródło bez ISIN – kwota zostaje do sprawdzenia, a ponowne wczytanie raportu to rozstrzyga', async () => {
  const p = await undone(undefined, 250)
  expect(p.restore.join(' ')).toContain('nie wiadomo, czy dotyczy tego papieru')
  expect(await view()).toEqual([150, true])
  await load(rep('2026-03-09', 'm', W(300, I, 250)))
  expect(await view()).toEqual([150, false])
})
it('#309: starszy wpis dziennika bez ISIN ani nie potwierdza, ani nie wyklucza – koszt zostaje do sprawdzenia', async () => {
  await load(rep('2026-02-09', 'l', W(280, J, 250))); await load(rep('2026-03-09', 'm', W(300, I, 250))); await load(rep('2026-04-09', 'k', W(400, I)))
  const j = (await db.meta.get('importJournal'))!
  await db.meta.put({ key: 'importJournal', value: { ...(j.value as any), entries: (j.value as any).entries.map((e: any) => ({ ...e, ...(e.costs ? { costs: e.costs.map((c: any) => c.slice(0, 3)) } : {}) })) } })
  await undo('m.pdf')
  expect(await view()).toEqual([150, true])
})

it('#309: dwa przejęte wiersze potrzebują dwóch wierszy z jednego raportu', async () => {
  const march = () => load(rep('2026-03-09', 'm', W(150, I, 110), W(150, I, 110))), april = () => load(rep('2026-04-09', 'k', W(200, I), W(200, I)))
  const earlier = async (files: [string, string, number][]) => {
    await wipe()
    for (const [day, name, n] of files) await load(rep(day, name, ...Array.from({ length: n }, () => W(150, I, 110))))
    await march(); await april()
    const p = await undo('m.pdf') as { restore: string[] }
    return [(await view())[0], p.restore.join(' ').includes('zostanie usunięty')]
  }
  expect(await earlier([['2026-02-09', 'l', 1]])).toEqual([null, true])
  expect(await earlier([['2026-02-09', 'l', 2]])).toEqual([180, false])
  expect(await earlier([['2026-01-09', 's', 1], ['2026-02-09', 'l', 1]])).toEqual([null, true])
})

it('#308: niedopasowany wiersz albo źródło tego samego ISIN blokuje eliminację', async () => {
  for (const march of [[W(150, I, 110), W(150, I, 110), W(150, J, 75)], [W(150, J, 75), W(150, I, 110), W(150, I, 110)]]) {
    await wipe(); await load(rep('2026-03-09', 'm', ...march)); await load(rep('2026-04-09', 'k', W(230, I), W(230)))
    expect(await costs()).toEqual([110, null])
  }
  await wipe(); await load(rep('2026-03-09', 'm', W(150, I, 110), W(150, J, 75))); await load(rep('2026-04-09', 'k', W(230, I), W(230, I), W(230)))
  expect(await costs()).toEqual([null, null, null])
})

it('niepewny koszt po cofnięciu zostaje niepewny także po nowszym raporcie bez kosztu', async () => {
  await load(rep('2026-02-09', 'l', W(280, undefined, 250))); await load(rep('2026-03-09', 'm', W(300, I, 250))); await load(rep('2026-04-09', 'k', W(400, I)))
  await undo('m.pdf')
  await load(rep('2026-05-09', 'j', W(400, I)))
  expect(await view()).toEqual([150, true])
})
it('dwa wiersze jednego papieru o różnym koszcie: suma przechodzi na nowszy raport', async () => {
  await load(rep('2026-03-09', 'm', W(100, I, 100), W(100, I, 120))); await load(rep('2026-04-09', 'k', W(200, I), W(200, I)))
  expect(await costs()).toEqual([100, 120])
})
it('cofnięcie importu: jeden przejęty koszt nie zasila drugiego wiersza', async () => {
  await load(rep('2026-03-09', 'm', W(100, undefined, 250), W(100, I))); await load(rep('2026-02-09', 'l', W(100, I), W(100, I, 250)))
  await load(rep('2026-04-09', 'k', W(200, I), W(200)))
  await undo('k.pdf')
  expect((await costs()).filter(c => c !== null)).toEqual([250])
})

it('#309: druga partia tego samego papieru w pozostałym raporcie – po cofnięciu kosztu nie ma', async () => {
  for (const second of [W(150, I, 70), W(150, I)]) {
    await wipe(); await load(rep('2026-02-09', 'l', W(150, I, 250), second)); await load(rep('2026-03-09', 'm', W(300, I, 250))); await load(rep('2026-04-09', 'k', W(400, I)))
    await undo('m.pdf')
    // #318: jak po wczytaniu samych pozostałych plików – w lutym były dwie partie, w kwietniu jest jedna, więc kosztu nie ma
    expect(await view()).toEqual([null, false])
  }
})

const dropBare = async () => {
  const j = (await db.meta.get('importJournal'))!.value as any
  await db.meta.put({ key: 'importJournal', value: { ...j, entries: j.entries.map(({ bare: _b, ...e }: any) => e) } })
}
it('#309: wpis bez listy wierszy bez kosztu podtrzymuje kwotę tylko do sprawdzenia', async () => {
  await load(rep('2026-02-09', 'l', W(150, I, 110), W(150, I))); await load(rep('2026-03-09', 'm', W(150, I, 110))); await load(rep('2026-04-09', 'k', W(200, I)))
  await dropBare()
  await undo('m.pdf')
  expect(await view()).toEqual([90, true])
})
it('#309/#318: wiersze bez ISIN przy dwóch papierach pod symbolem nie podtrzymują żadnego kosztu', async () => {
  for (const [rows, left] of [[1, []], [2, []]] as const) for (const pair of [[I, J], [J, I]]) {
    await wipe(); await load(rep('2026-02-09', 'l', ...Array.from({ length: rows }, () => W(150, undefined, 110))))
    await load(rep('2026-03-09', 'm', ...pair.map(x => W(150, x, 110)))); await load(rep('2026-04-09', 'k', ...pair.map(x => W(200, x))))
    await undo('m.pdf')
    expect((await costs()).filter(c => c !== null)).toEqual(left)
  }
})
it('#309: każdy papier ze swoim wierszem pozostaje pewny', async () => {
  await load(rep('2026-02-09', 'l', W(150, I, 110), W(150, J, 110))); await load(rep('2026-03-09', 'm', W(150, I, 110), W(150, J, 110))); await load(rep('2026-04-09', 'k', W(200, I), W(200, J)))
  await undo('m.pdf')
  expect(await view()).toEqual([180, false])
})
