import 'fake-indexeddb/auto'
/** #318: koszt przejęty między raportami wynika z zestawu obowiązujących raportów, nie z kolejności wczytania. Dane fikcyjne. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
const { buildModel, readModelData, syncOpenings } = await import('../src/model') as any
const { ensureCostBasis } = await import('../src/costBasis')
const { exportAll, importAll } = await import('../src/db') as any
const { deriveCosts } = await import('../src/core/reportCosts')
const { JOURNAL_MAX } = await import('../src/core/importJournal') as any

const text = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer }) as unknown as File
async function load(f: File, opt: any = {}) { for (let i = 0; i < 4; i++) { try { return await importFile(f, opt) } catch (e: any) {
  if (e instanceof ImportNeedsAccount) opt = { ...opt, accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed }
  else if (e instanceof ImportNeedsOverlap) opt = { ...e.answers, overlap: { print: e.print, distinct: [] } }
  else throw e } } throw new Error('pytania') }
const undo = async (file: string) => { const e = (await importJournal()).find(x => x.file === file && !x.undone)!; const p = (await previewImportUndo(e.id))!; await undoImport(e.id, p.print); return p }
const wipe = () => Promise.all(db.tables.map(t => t.clear()))
beforeEach(wipe)

const I = 'IE0000000001', J = 'DE0000000002'
/** Wiersz raportu: ISIN ('' = plik go nie podaje), sztuki, koszt (null = brak). Wycena zawsze 100 za sztukę. */
type Row = [string, number, number | null]
const rep = (name: string, day: string, rows: Row[], account = '11223344') => text(`${name}.pdf`, ['INSTRUMENTY FINANSOWE RAPORT', `Rachunek inwestycyjny: ${account}`, `Stan na: ${day} 17:00:00`, 'Rynek kasowy',
  ...rows.flatMap(([isin, q, c]) => [`ETFX ${q} 100,00 PLN ${q * 100},00 PLN`, ...(isin ? [`ISIN: ${isin}`] : []), ...(c !== null ? [`Koszt nabycia: ${c},00 PLN`] : [])])].join('\n'))
const DAYS = ['2026-03-09', '2026-04-09', '2026-05-09', '2026-06-09']
const files = (set: Row[][], account?: string) => set.map((rows, i) => ({ name: `r${i + 3}`, file: () => rep(`r${i + 3}`, DAYS[i]!, rows, account) }))
/** Co widzi użytkownik i co jest zapisane: wartość, zysk, znak „do sprawdzenia”; wiersze raportu z kosztem i jego pochodzeniem. */
const state = async () => {
  await syncOpenings(); await ensureCostBasis()
  const m = await buildModel(db, await readModelData())
  return JSON.stringify({ h: m.holdings.map((h: any) => [h.account, h.symbol, h.value, h.gain, !!h.costUnchecked]).sort(),
    s: (await db.snapshots.toArray()).map(s => [s.account, s.asOf, s.positions.map(p => [p.isin ?? '', !!p.isinCarried, p.quantity, p.cost, !!p.costCarried, p.costIsin ?? '', !!p.costUncertain])]) })
}
const gain = async () => { const s = JSON.parse(await state()); return s.h.map((h: any) => [h[3], h[4]]) }
const perms = <T,>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])))

const SETS: [string, Row[][], [number | null, boolean][]][] = [
  ['70/90/brak: różne kwoty – najnowsza, do sprawdzenia', [[[I, 1, 70]], [[I, 1, 90]], [[I, 1, null]]], [[10, true]]],
  ['70/120/brak', [[[I, 1, 70]], [[I, 1, 120]], [[I, 1, null]]], [[-20, true]]],
  ['70/0/brak: koszt 0 jest kosztem', [[[I, 1, 70]], [[I, 1, 0]], [[I, 1, null]]], [[100, true]]],
  ['70/70/brak: zgodne źródła – koszt pewny', [[[I, 1, 70]], [[I, 1, 70]], [[I, 1, null]]], [[30, false]]],
  ['70/90/95: własny koszt najnowszego raportu', [[[I, 1, 70]], [[I, 1, 90]], [[I, 1, 95]]], [[5, false]]],
  ['70/brak/brak: raport bez kosztu nie przerywa ciągłości', [[[I, 1, 70]], [[I, 1, null]], [[I, 1, null]]], [[30, false]]],
  ['70 za 1 szt./150 za 2 szt./brak przy 2 szt.', [[[I, 1, 70]], [[I, 2, 150]], [[I, 2, null]]], [[50, false]]],
  ['70 za 1 szt./150 za 2 szt./brak przy 1 szt.: zmiana liczby sztuk po drodze', [[[I, 1, 70]], [[I, 2, 150]], [[I, 1, null]]], [[null, false]]],
  ['układ 564 z #308: wiersz bez numeru, raport z dwoma papierami', [[['', 1, 250], [I, 1, 70]], [[I, 1, null]], [['', 1, null]]], [[null, false]]],
  ['dwa papiery pod symbolem, każdy ze swoim numerem', [[[I, 1, 70], [J, 1, 40]], [[J, 1, 45], [I, 1, null]], [[I, 1, null], [J, 1, null]]], [[85, true]]],
]

describe('ten sam zestaw raportów w każdej kolejności', () => {
  for (const [name, set, want] of SETS) it(name, async () => {
    const all = files(set), seen = new Set<string>()
    for (const order of perms(all)) {
      await wipe()
      for (const f of order) await load(f.file())
      const first = await state()
      seen.add(first)
      // ponowne wczytanie plików niczego nie zmienia
      for (const f of [...order].reverse()) await load(f.file())
      expect(await state()).toBe(first)
      // kopia zapasowa i odtworzenie
      const copy = JSON.parse(JSON.stringify(await exportAll()))
      await wipe(); await importAll(copy)
      expect(await state()).toBe(first)
    }
    expect(seen.size).toBe(1)
    const g = await gain()
    if (want.length === 1 && g.length === 1) expect(g).toEqual(want)
  })
})

describe('cofnięcie jednego importu = wczytanie samych pozostałych', () => {
  for (const [name, set] of SETS) it(name, async () => {
    const all = files(set)
    for (const order of perms(all)) for (const out of all) {
      await wipe()
      for (const f of order) if (f !== out) await load(f.file())
      const want = await state()
      await wipe()
      for (const f of order) await load(f.file())
      await undo(`${out.name}.pdf`)
      expect(await state(), `${order.map(f => f.name)} bez ${out.name}`).toBe(want)
    }
  })
  it('przykład ze zgłoszenia: 3, 4, 5 i cofnięcie kwietnia zostawia koszt z marca', async () => {
    const [m, k, j] = files(SETS[0]![1])
    await load(m!.file()); await load(k!.file()); await load(j!.file())
    expect(await gain()).toEqual([[10, true]])
    await undo('r4.pdf')
    expect(await gain()).toEqual([[30, false]])
  })
})

it('losowo: kolejność wczytania i cofnięcia nie zmienia wyniku', async () => {
  let x = 20261231; const r = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff }
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!
  const mix = <T,>(a: T[]) => a.map(f => [r(), f] as const).sort((a, b) => a[0] - b[0]).map(f => f[1])
  const bad: string[] = []
  for (let n = 0; n < 600; n++) {
    const count = 3 + Math.floor(r() * 2)
    const set: Row[][] = Array.from({ length: count }, () => Array.from({ length: r() < 0.3 ? 2 : 1 }, (): Row => [pick([I, I, J, '']), pick([1, 1, 2]), pick([null, null, 70, 90, 0, 250])]))
    const all = files(set), order = mix(all), gone = mix(all).slice(0, Math.floor(r() * count))
    await wipe()
    for (const f of [...all].filter(f => !gone.includes(f))) await load(f.file())
    const want = await state()
    await wipe()
    for (const f of order) await load(f.file())
    for (const f of gone) await undo(`${f.name}.pdf`)
    const got = await state()
    if (got !== want) bad.push(`${JSON.stringify(set)} kolejność ${order.map(f => f.name)} cofnięte ${gone.map(f => f.name)}\n jest   ${got}\n ma być ${want}`)
  }
  console.log({ bad: bad.length }, bad.slice(0, 3).join('\n'))
  expect(bad.length).toBe(0)
}, 200_000)

describe('cofanie, gdy raport cofanego importu był uzupełniany przez starsze', () => {
  it('raport zastąpiony nowszym: cofnięcie jego i potem starszego nie przywraca go', async () => {
    const f0 = () => rep('f0', '2026-02-09', [['', 2, null], [I, 1, 70]]), f1 = () => rep('f1', '2026-03-09', [['', 1, 70], [J, 1, null]])
    const f2 = () => rep('f2', '2026-04-09', [[I, 1, null], ['', 1, null], [J, 1, null]]), f3 = () => rep('f3', '2026-05-09', [[I, 2, 90], [I, 2, null], ['', 1, null]])
    await load(f1()); await load(f3())
    const want = await state()
    await wipe()
    await load(f2()); await load(f0()); await load(f1()); await load(f3())
    await undo('f2.pdf'); await undo('f0.pdf')
    expect(await state()).toBe(want)
  })
})

describe('reguła', () => {
  const src = (id: string, asOf: string, ...rows: [string, number, number | null, string][]) => ({ id, asOf, rows })
  it('dwie różne kwoty z tej samej chwili: kosztu nie ma', () => {
    const cur: [string, number, number | null, string][] = [['X', 1, null, I]]
    expect(deriveCosts('2026-05-01', cur, [src('a', '2026-04-01', ['X', 1, 70, I]), src('b', '2026-04-01', ['X', 1, 90, I])]).size).toBe(0)
    expect(deriveCosts('2026-05-01', cur, [src('a', '2026-04-01', ['X', 1, 70, I]), src('b', '2026-04-01', ['X', 1, 70, I])]).get(cur[0]!)).toMatchObject({ cost: 70, check: false })
  })
  it('przerwa w ciągłości odcina starsze źródła', () => {
    const cur: [string, number, number | null, string][] = [['X', 1, null, I]]
    // w kwietniu papieru nie było: koszt z marca nie przechodzi
    expect(deriveCosts('2026-05-01', cur, [src('a', '2026-03-01', ['X', 1, 70, I]), src('b', '2026-04-01', ['Y', 1, 5, J])]).size).toBe(0)
  })
  it('drugi rachunek nie jest źródłem', async () => {
    await load(rep('a', DAYS[0]!, [[I, 1, 70]], '11223344')); await load(rep('b', DAYS[1]!, [[I, 1, null]], '55667788'))
    const costs = (await db.snapshots.toArray()).map(s => s.positions[0]!.cost).sort()
    expect(costs).toEqual([70, null])
  })
})

describe('starsze dane', () => {
  /** Dziennik jak sprzed #318: bez chwili raportu (a starszy także bez wierszy bez kosztu). */
  const legacy = async (dropBare = false) => {
    const j = (await db.meta.get('importJournal'))!.value as any
    await db.meta.put({ key: 'importJournal', value: { ...j, entries: j.entries.map(({ report: _r, bare, ...e }: any) => ({ ...e, ...(dropBare ? {} : { bare }) })) } })
  }
  it('zapisana kwota nie zmienia się sama; po nowym raporcie zostaje, oznaczona', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    await legacy(true)
    const before = await state()
    expect(await gain()).toEqual([[30, false]])
    // samo otwarcie aplikacji niczego nie przelicza
    expect(await state()).toBe(before)
    await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[30, true]])
    // ponowne wczytanie raportu z kosztem rozstrzyga
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]]))
    expect(await gain()).toEqual([[30, false]])
    // i zostaje rozstrzygnięte przy kolejnych importach
    await load(rep('r6', DAYS[3]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[30, false]])
  })
  it('import bez raportu i jego cofnięcie nie ruszają zapisanych kwot', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    await legacy(true)
    const before = await state()
    await load(text('ops.csv', 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-01-10;PKO;11223344;DEPOSIT;;;;PLN;;100\n'))
    expect((await importJournal()).some(x => x.file === 'ops.csv')).toBe(true)
    expect(await db.tx.count()).toBeGreaterThan(0)
    await undo('ops.csv')
    expect(await state()).toBe(before)
  })
  it('cofnięcie starszego wpisu, który podał kwotę, usuwa ją; inny plik z tą samą kwotą ją podtrzymuje jako do sprawdzenia', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    await legacy()
    await undo('r3.pdf')
    expect(await gain()).toEqual([[null, false]])
    await wipe()
    await load(rep('r2', '2026-02-09', [[I, 1, 70]])); await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    await legacy()
    await undo('r3.pdf')
    expect(await gain()).toEqual([[30, true]])
  })
  for (const dropBare of [true, false]) it(`sprzeczny starszy wpis: ponowne wczytanie jednego raportu nie daje kwoty pewnej (${dropBare ? 'bez' : 'z'} listą wierszy)`, async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, 90]])); await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    // stan, jaki zostawiała dawna wersja przy kolejności 3, 5, 4: zapisane 70 bez oznaczenia
    const s = (await db.snapshots.toArray())[0]!
    await db.snapshots.put({ ...s, positions: s.positions.map(({ costUncertain: _u, ...q }) => ({ ...q, cost: 70, costIsin: I })) })
    await legacy(dropBare)
    expect(await gain()).toEqual([[30, false]])
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]]))
    expect(await gain()).toEqual([[30, true]])
    // wszystkie raporty wczytane ponownie: jak od zera
    await load(rep('r4', DAYS[1]!, [[I, 1, 90]])); await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[10, true]])
  })
  it('zgodny starszy wpis niczego nie oznacza', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, 70]])); await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    await legacy()
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r6', DAYS[3]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[30, false]])
  })
  it('źródło starsze niż 50 importów (bez „stanu sprzed”) nadal jest źródłem', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    const j = (await db.meta.get('importJournal'))!.value as any
    await db.meta.put({ key: 'importJournal', value: { ...j, entries: j.entries.map(({ changes, ...e }: any) => (e.file === 'r3.pdf' ? { ...e, noUndo: 'starszy import' } : { ...e, changes })) } })
    await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[30, false]])
  })
  it('źródło spoza limitu dziennika: kwota zostaje, oznaczona', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    const j = (await db.meta.get('importJournal'))!.value as any
    expect(JOURNAL_MAX).toBe(200)
    // wpis marca wypadł z dziennika
    await db.meta.put({ key: 'importJournal', value: { ...j, entries: j.entries.filter((e: any) => e.file !== 'r3.pdf') } })
    await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[30, true]])
  })
})

describe('po #320: konkurencyjny wiersz bez numeru, ta sama chwila, podgląd', () => {
  for (const [name, c] of [['z innym kosztem', 130], ['bez kosztu', null]] as const) it(`A 90 i wiersz bez ISIN ${name}: 90 do sprawdzenia`, async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 90], ['', 1, c]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[10, true]])
  })
  it('A 90 i B 130: koszt pewny', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 90], [J, 1, 130]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    expect(await gain()).toEqual([[10, false]])
  })
  it('dwa raporty z tej samej chwili z różnym kosztem: do sprawdzenia w obu kolejnościach, identyczne bez znaku', async () => {
    const a = () => rep('a', DAYS[0]!, [[I, 1, 70]]), b = () => rep('b', DAYS[0]!, [[I, 1, 90]]), c = () => rep('c', DAYS[0]!, [[I, 1, 70]])
    await load(a()); await load(b())
    expect(await gain()).toEqual([[10, true]])
    await undo('b.pdf')
    expect(await gain()).toEqual([[30, false]])
    await wipe(); await load(b()); await load(a())
    expect(await gain()).toEqual([[30, true]])
    await wipe(); await load(a()); await load(c())
    expect(await gain()).toEqual([[30, false]])
  })
  it('potwierdzenie spornej kwoty własnej zdejmuje znak', async () => {
    await load(rep('a', DAYS[0]!, [[I, 1, 70]])); await load(rep('b', DAYS[0]!, [[I, 1, 90]]))
    await state()
    const { saveReportCost } = await import('../src/costBasis')
    const s = (await db.snapshots.toArray())[0]!
    await saveReportCost(s.account, 'ETFX', 70)
    expect(await gain()).toEqual([[30, false]])
  })
  it('podgląd mówi o zmianie i zniknięciu kwoty także, gdy stan sprzed importu jest już właściwy', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 120]])); await load(rep('r5', DAYS[2]!, [[I, 1, null]])); await load(rep('r4', DAYS[1]!, [[I, 1, 90]]))
    expect((await undo('r4.pdf')).restore).toContain('koszt nabycia przejęty z innych raportów zmieni się: ETFX z 90,00 zł na 120,00 zł (pewny)')
    await wipe()
    await load(rep('r5', DAYS[2]!, [[I, 1, null]])); await load(rep('r3', DAYS[0]!, [[I, 1, 70]]))
    expect((await undo('r3.pdf')).restore).toContain('koszt nabycia przejęty z tego raportu zostanie usunięty: ETFX')
  })
  it('#309: powrót własnego kosztu z pliku nie jest zapowiadany jako „do sprawdzenia”', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, null]]))
    expect((await undo('r4.pdf')).restore.join(' ')).not.toMatch(/sprawdzenia|zmieni się/)
  })
  it('podgląd zapowiada znak, którego wcześniej nie było (z własnego kosztu na przejęty)', async () => {
    await load(rep('r5', DAYS[1]!, [[I, 1, null]])); await load(rep('r4', DAYS[0]!, [['', 1, 70]])); await load(rep('r6', DAYS[2]!, [[I, 1, 90]]))
    const p = await undo('r6.pdf')
    expect(await gain()).toEqual([[30, true]])
    expect(p.restore.join(' ')).toContain('nie wiadomo, czy dotyczy tego papieru')
  })
  it('#318: raporty z jednej chwili liczą się jako grupa – brak ciągłości w jednym zabiera koszt niezależnie od treści pliku', async () => {
    for (const pad of ['', ' ', '  ', '   ']) for (const flip of [false, true]) {
      await wipe()
      const a = () => rep('a', DAYS[0]!, [[I, 1, 70]]), padded = async () => text('a.pdf', (await a().text()) + pad), b = () => rep('b', DAYS[0]!, [[I, 2, 150]])
      if (flip) { await load(b()); await load(await padded()) } else { await load(await padded()); await load(b()) }
      await load(rep('c', DAYS[1]!, [[I, 1, null]]))
      expect(await gain(), `spacje ${pad.length}, odwrotnie ${flip}`).toEqual([[null, false]])
    }
  })
  it('podgląd cofnięcia mówi o zmianie przejętej kwoty', async () => {
    await load(rep('r3', DAYS[0]!, [[I, 1, 70]])); await load(rep('r4', DAYS[1]!, [[I, 1, 90]])); await load(rep('r5', DAYS[2]!, [[I, 1, null]]))
    expect((await undo('r4.pdf')).restore).toContain('koszt nabycia przejęty z innych raportów zmieni się: ETFX z 90,00 zł na 70,00 zł (pewny)')
  })
})

it('losowo, raporty z jednej chwili: cofnięcie = wczytanie pozostałych w tej samej kolejności', async () => {
  let x = 320; const r = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff }
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!
  const mix = <T,>(a: T[]) => a.map(f => [r(), f] as const).sort((a, b) => a[0] - b[0]).map(f => f[1])
  const bad: string[] = []
  for (let n = 0; n < 400; n++) {
    // wszystkie raporty z jednej chwili i z tymi samymi papierami, różne tylko koszty. Poza tym układem (nowszy raport nad dwoma z jednej chwili)
    // cofnięcie przywraca stan z dziennika, który może pochodzić z wcześniej wczytanego z nich; znak „do sprawdzenia” zostaje
    const count = 3 + Math.floor(r() * 2), shape = r() < 0.3 ? [I, pick([J, ''])] : [I]
    const all = Array.from({ length: count }, (_, i) => {
      const rows = shape.map((isin): Row => [isin, 1, pick([null, null, 70, 90])]), day = DAYS[0]!
      return { name: `r${i + 3}`, rows, day, file: () => rep(`r${i + 3}`, day, rows) }
    })
    // dwa pliki o tej samej treści to jeden plik – takie zestawy pomijamy
    if (new Set(all.map(f => JSON.stringify([f.day, f.rows]))).size < count) continue
    const order = mix(all), gone = mix(all).slice(0, 1 + Math.floor(r() * (count - 1)))
    await wipe()
    for (const f of order.filter(f => !gone.includes(f))) await load(f.file())
    const want = await state()
    await wipe()
    for (const f of order) await load(f.file())
    for (const f of gone) await undo(`${f.name}.pdf`)
    const got = await state()
    if (got !== want) bad.push(`${JSON.stringify(all.map(f => [f.name, f.day, f.rows]))} kolejność ${order.map(f => f.name)} cofnięte ${gone.map(f => f.name)}\n jest   ${got}\n ma być ${want}`)
  }
  console.log({ bad: bad.length }, bad.slice(0, 3).join('\n'))
  expect(bad.length).toBe(0)
}, 200_000)
