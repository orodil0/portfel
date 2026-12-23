import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualReport, snapshotPrices } from '../src/core/manualReport'
import type { Account } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta, exportAll, importAll } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { buildModel, createOpening } = await import('../src/model')
const { performance } = await import('../src/core/performance')
const { importLinks, previewUndo, undoImportLink, UndoPlanChanged, createBalance, BalanceChanged } = await import('../src/importLink')

/**
 * #71 i #72, uwagi audytora z 22.12 (2/4 i 3/4): znacznik wyłącznego pochodzenia przy operacji, ręczne zaznaczanie niepewnych,
 * zatwierdzanie konkretnego planu cofnięcia, wspólna transakcja operacji i bilansu. Dane fikcyjne (przykład T02).
 */
const A: Account = { key: 'Własny|A', broker: 'Własny', number: 'A', label: 'Mój rachunek', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const HEAD = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const DEP = '2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n', BUY = '2026-01-01;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const B = HEAD + DEP + BUY
/** Inny eksport tego samego rachunku z pliku: te same dwa wiersze i wpłata 700. */
const B2 = B + '2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;700\n'
/** Plik rachunku A z identyczną wpłatą 500 (ta sama operacja widziana przez drugi plik). */
const FILE_A = HEAD + '2026-01-01;Własny;A;DEPOSIT;;;;PLN;;500\n'
const file = (text = B, name = 'fundusz.csv') => new File([text], name)
const total = async () => { const m = await buildModel(); return Math.round(performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-01-02T12:00:00Z', m.reports).endValue) }
const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }
const rows = async () => (await db.tx.toArray()).map(t => [t.account, t.type, t.amount || t.quantity, t.source, t.origin ?? null, !!t.linked])
const link = async () => importFile(file(), { accounts: { 'Fundusz|B': A.key }, opening: [A.key] })
const undo = async (pick: number[] = []) => { const p = (await previewUndo('Fundusz|B', A.key, pick))!; return undoImportLink('Fundusz|B', A.key, p.pick, p.print) }

beforeEach(async () => {
  await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()])
  await db.accounts.put(A)
  const snap = buildManualReport(A, '2026-01-01', [{ kind: 'amount' as const, symbol: '', name: 'Reszta', quantity: 1, price: 9500, currency: 'PLN', cost: null },
    { kind: 'units' as const, symbol: 'ABC', name: 'ABC', quantity: 5, price: 100, currency: 'PLN', cost: null }], null, undefined, '2026-01-02')
  await db.snapshots.put(snap)
  await db.prices.bulkPut(snapshotPrices(snap).map(p => ({ ...p, asOf: '2026-01-01', source: 'ręcznie' })))
})
afterEach(() => { vi.restoreAllMocks() })

describe('#71: znacznik wyłącznego pochodzenia zapisany przy operacji', () => {
  it('nowy import B → A zapisuje znacznik razem z operacją; cofnięcie usuwa dokładnie operacje B; znacznik przechodzi przez kopię', async () => {
    await link()
    expect(await rows()).toEqual(expect.arrayContaining([[A.key, 'DEPOSIT', 500, 'csv', 'Fundusz|B', true], [A.key, 'BUY', 5, 'csv', 'Fundusz|B', true]]))
    expect(await importLinks()).toMatchObject([{ ops: 2, unsure: 0 }])
    const copy = await exportAll()
    await importAll(JSON.parse(JSON.stringify(copy)))
    expect((await db.tx.toArray()).filter(t => t.source === 'csv').every(t => !!t.linked)).toBe(true)
    expect(await undo()).toEqual({ removed: 2, opening: 1, left: 0 })
    expect(await db.tx.count()).toBe(0)
    expect(await total()).toBe(10000)
  })

  it('B → A, potem plik A z tą samą wpłatą: wspólna operacja traci znacznik na stałe i zostaje po cofnięciu razem z korektą', async () => {
    await link()
    expect(await importFile(file(FILE_A, 'a.csv'))).toMatch(/0 nowych.*1 już było/)
    const dep = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
    expect(dep.linked).toBeUndefined()
    await setMeta('txEdits', { [dep.extId!]: { note: 'korekta wpłaty' } })
    // ponowny import pliku B nie przywraca znacznika
    await importFile(file())
    expect((await db.tx.get(dep.id!))!.linked).toBeUndefined()
    expect(await importLinks()).toMatchObject([{ ops: 1, unsure: 1 }])
    const p = (await previewUndo('Fundusz|B', A.key))!
    expect(p.sure.map(o => o.text)).toEqual(['2026-01-01 BUY ABC 5 × 100 PLN'])
    expect(p.uncertain.map(o => o.id)).toEqual([dep.id]); expect(p.pick).toEqual([])
    expect(await undoImportLink('Fundusz|B', A.key, p.pick, p.print)).toEqual({ removed: 1, opening: 0, left: 1 })
    expect(await rows()).toEqual(expect.arrayContaining([[A.key, 'DEPOSIT', 500, 'csv', 'Fundusz|B', false]]))
    expect((await db.tx.toArray()).filter(t => t.source === 'csv')).toHaveLength(1)
    expect(await getMeta('txEdits', {})).toEqual({ [dep.extId!]: { note: 'korekta wpłaty' } })
    expect(await total()).toBe(Math.round(p.after))
  })

  it('odwrotna kolejność – plik A, potem B → A: wpłata z pliku A nigdy nie dostaje znacznika; cofnięcie usuwa tylko zakup', async () => {
    await importFile(file(FILE_A, 'a.csv'))
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).toMatch(/1 nowych.*1 już było/)
    expect(await rows()).toEqual(expect.arrayContaining([[A.key, 'DEPOSIT', 500, 'csv', 'Fundusz|B', false], [A.key, 'BUY', 5, 'csv', 'Fundusz|B', true]]))
    expect(await undo()).toMatchObject({ removed: 1, left: 1 })
    expect((await db.tx.toArray()).filter(t => t.source === 'csv').map(t => t.type)).toEqual(['DEPOSIT'])
  })

  it('inny eksport tego samego rachunku (inny skrót pliku) rozpoznaje wiersze: znaczniki obu znikają, nowy wiersz ma własny', async () => {
    await link()
    await importFile(file(B2, 'fundusz-nowszy.csv'))
    expect((await db.tx.toArray()).filter(t => t.source === 'csv').map(t => [t.amount || t.quantity, !!t.linked]).sort()).toEqual([[5, false], [500, false], [700, true]])
    const p = (await previewUndo('Fundusz|B', A.key))!
    expect([p.sure.length, p.uncertain.length]).toEqual([1, 2])
  })
})

describe('#71: starsze dane bez znacznika – nic nie znika bez zaznaczenia', () => {
  /** Stan jak ze starszej wersji: operacje dopisane z B do A mają `origin`, ale nie mają znacznika. */
  const older = async () => { await link(); await db.tx.toCollection().modify(t => { delete t.linked }) }

  for (const missing of ['clear', 'keep'] as const) for (const withA of [true, false]) {
    it(`kopia bez rejestru importu, odtworzenie „${missing === 'clear' ? 'wyczyść' : 'zachowaj'}”, historia ${withA ? 'B → A, potem A' : 'tylko B → A'}: bez zaznaczenia zostają obie operacje i korekta, także po kolejnym eksporcie i odtworzeniu`, async () => {
      await older()
      if (withA) await importFile(file(FILE_A, 'a.csv'))
      const dep = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
      await setMeta('txEdits', { [dep.extId!]: { note: 'korekta' } })
      if (missing === 'keep') await db.issues.add({ key: 'obcy', file: 'inny.csv', broker: 'X', at: '2026-01-01', status: 'open', where: 'w', raw: 'r', reason: 'obcy wpis', level: 'warning' } as any)
      const v2 = JSON.parse(JSON.stringify(await exportAll())); delete v2.issues
      await importAll(v2, { missing })
      const again = JSON.parse(JSON.stringify(await exportAll()))
      await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.meta.clear()])
      await importAll(again)
      const p = (await previewUndo('Fundusz|B', A.key))!
      expect([p.sure.length, p.uncertain.length, p.pick.length]).toEqual([0, 2, 0])
      expect(await undoImportLink('Fundusz|B', A.key, p.pick, p.print)).toMatchObject({ removed: 0, left: 2 })
      expect((await db.tx.toArray()).filter(t => t.source === 'csv').map(t => t.type).sort()).toEqual(['BUY', 'DEPOSIT'])
      expect(await getMeta('txEdits', {})).toEqual({ [dep.extId!]: { note: 'korekta' } })
      expect(await getMeta('importLinks', null)).toEqual([]) // powiązanie zdjęte, operacje zostały
      expect(await total()).toBe(Math.round(p.after))
      // i jeszcze jeden obieg kopii
      const third = JSON.parse(JSON.stringify(await exportAll()))
      await importAll(third)
      expect((await db.tx.toArray()).filter(t => t.source === 'csv')).toHaveLength(2)
      expect(await getMeta('txEdits', {})).toEqual({ [dep.extId!]: { note: 'korekta' } })
    })
  }

  it('ponowny import tego samego pliku nie nadaje znacznika istniejącym operacjom', async () => {
    await older()
    expect(await importFile(file())).toMatch(/0 nowych.*2 już było/)
    expect((await db.tx.toArray()).some(t => t.linked)).toBe(false)
    expect(await importLinks()).toMatchObject([{ ops: 0, unsure: 2 }])
  })

  it('zaznaczenie niepewnej operacji: usunięta tylko ona (z własną korektą), wartość zgodna z podglądem', async () => {
    await older()
    const [dep, buy] = ['DEPOSIT', 'BUY'].map(async ty => (await db.tx.toArray()).find(t => t.type === ty)!)
    const d = await dep, b = await buy
    await setMeta('txEdits', { [d.extId!]: { note: 'do usunięcia' }, [b.extId!]: { note: 'zostaje' } })
    const p = (await previewUndo('Fundusz|B', A.key, [d.id!]))!
    expect(p).toMatchObject({ pick: [d.id], edits: 1 })
    expect(await undoImportLink('Fundusz|B', A.key, p.pick, p.print)).toMatchObject({ removed: 1, left: 1 })
    expect((await db.tx.toArray()).filter(t => t.source === 'csv').map(t => t.type)).toEqual(['BUY'])
    expect(await getMeta('txEdits', {})).toEqual({ [b.extId!]: { note: 'zostaje' } })
    expect(await total()).toBe(Math.round(p.after))
  })

  it('zaznaczenie operacji spoza listy niepewnych niczego nie usuwa', async () => {
    await link()
    const id = await db.tx.add({ account: A.key, date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 200, source: 'manual' })
    const p = (await previewUndo('Fundusz|B', A.key, [id as number]))!
    expect(p.pick).toEqual([])
    await undoImportLink('Fundusz|B', A.key, [id as number], (await previewUndo('Fundusz|B', A.key, [id as number]))!.print)
    expect((await db.tx.get(id as number))!.amount).toBe(200)
  })
})

describe('#71: zatwierdzany jest konkretny plan – zmiana po podglądzie wstrzymuje cały zapis', () => {
  const cases: [string, () => Promise<void>][] = [
    ['dodanie operacji (import B z wpłatą 700)', async () => { await importFile(file(B2, 'fundusz-nowszy.csv')) }],
    ['zamiana przy tej samej liczbie wpisów (wpłata 700 zamiast 500)', async () => {
      const d = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
      await db.tx.delete(d.id!); await db.tx.add({ ...d, id: undefined, amount: 700, extId: 'csv2:inna:1' })
    }],
    ['edycja kwoty bez zmiany identyfikatora', async () => { const d = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!; await db.tx.update(d.id!, { amount: 650 }) }],
    ['zmiana bilansu otwarcia', async () => { const o = (await db.tx.toArray()).find(t => t.source === 'opening')!; await db.tx.update(o.id!, { price: o.price + 100 }) }],
    ['korekta usuwanej operacji', async () => { const d = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!; await setMeta('txEdits', { [d.extId!]: { amount: 510 } }) }],
    ['nowa operacja ręczna na rachunku docelowym', async () => { await db.tx.add({ account: A.key, date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 200, source: 'manual' }) }],
  ]
  for (const [name, change] of cases) it(`${name}: nic nie zapisano, stan jak po zmianie w drugiej karcie; nowy podgląd zgadza się z wynikiem`, async () => {
    await link()
    const seen = (await previewUndo('Fundusz|B', A.key))!
    await change()
    const after = await dump()
    await expect(undoImportLink('Fundusz|B', A.key, seen.pick, seen.print)).rejects.toBeInstanceOf(UndoPlanChanged)
    expect(await dump()).toEqual(after)
    const fresh = (await previewUndo('Fundusz|B', A.key))!
    expect(fresh.print).not.toBe(seen.print)
    await undoImportLink('Fundusz|B', A.key, fresh.pick, fresh.print)
    expect(await total()).toBe(Math.round(fresh.after))
  })

  it('zaznaczenia należą do planu: odcisk z innym wyborem niepewnych nie przechodzi', async () => {
    await link(); await db.tx.toCollection().modify(t => { delete t.linked })
    const d = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
    const none = (await previewUndo('Fundusz|B', A.key))!
    const before = await dump()
    await expect(undoImportLink('Fundusz|B', A.key, [d.id!], none.print)).rejects.toBeInstanceOf(UndoPlanChanged)
    expect(await dump()).toEqual(before)
  })

  it('cofnięcie wykonane wcześniej w drugiej karcie: drugie zatwierdzenie niczego nie zmienia', async () => {
    await link()
    const seen = (await previewUndo('Fundusz|B', A.key))!
    await undo()
    const after = await dump()
    const e = await undoImportLink('Fundusz|B', A.key, seen.pick, seen.print).catch(x => x)
    expect(e).toBeInstanceOf(UndoPlanChanged); expect(e.gone).toBe(true)
    expect(await dump()).toEqual(after)
    expect(await previewUndo('Fundusz|B', A.key)).toBeNull()
  })
})

describe('#71: zbieżne wpisy pozostawione na A są wskazywane przed kolejnym importem B', () => {
  const leave = async () => { await link(); await db.tx.toCollection().modify(t => { delete t.linked }); await undo() } // obie operacje niepewne, zostają na A

  it('import B po cofnięciu pyta i wymienia zbieżne wiersze; „osobno” bez zaznaczenia nie zapisuje ich drugi raz i pamięta decyzję', async () => {
    await leave()
    expect(await getMeta('importUndone', {})).toEqual({ 'Fundusz|B': { to: [A.key] } })
    const e = await importFile(file()).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown[0].left).toMatchObject([{ key: A.key, label: 'Mój rachunek', overlap: [{ row: 2 }, { row: 3 }] }])
    const before = await total()
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' }, seen: e.seen, existed: e.existed })).toMatch(/0 nowych.*2 pominięto jako zapisane na innym rachunku/)
    expect(await total()).toBe(before)
    expect((await db.tx.toArray()).filter(t => t.account === 'Fundusz|B')).toEqual([])
    // decyzja zapamiętana: ponowny import nie pyta i nic nie dopisuje
    expect(await importFile(file())).toMatch(/0 nowych/)
    expect(await total()).toBe(before)
  })

  it('wiersz zaznaczony jako odrębna operacja jest zapisywany na osobnym rachunku, pozostałe nie', async () => {
    await leave()
    const e = await importFile(file()).catch(x => x)
    const dep = e.unknown[0].left[0].overlap.find((o: any) => /DEPOSIT/.test(o.text))
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' }, distinct: [dep.id], seen: e.seen, existed: e.existed })).toMatch(/1 nowych.*1 pominięto/)
    expect((await db.tx.toArray()).filter(t => t.account === 'Fundusz|B').map(t => t.type)).toEqual(['DEPOSIT'])
  })

  it('pytanie pojawia się także wtedy, gdy w aplikacji nie ma rachunków ręcznych (bez niego powstałby nowy rachunek i podwojenie)', async () => {
    await leave()
    await db.accounts.update(A.key, { manual: false } as any)
    const e = await importFile(file()).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown[0].left[0].overlap).toHaveLength(2)
    expect(e.manual.map((m: any) => m.key)).toEqual([A.key])
    expect(await db.accounts.count()).toBe(1)
  })

  it('ponowne dopisanie do A rozpoznaje pozostawione wpisy i niczego nie dubluje', async () => {
    await leave()
    const e = await importFile(file()).catch(x => x)
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key }, seen: e.seen, existed: e.existed })).toMatch(/0 nowych.*2 już było/)
    expect((await db.tx.toArray()).filter(t => t.source === 'csv')).toHaveLength(2)
    expect((await db.tx.toArray()).some(t => t.linked)).toBe(false)
  })

  it('cofnięcie bez pozostawionych wpisów: kolejny import zachowuje się jak pierwszy (bez listy zbieżnych)', async () => {
    await link(); await undo()
    const e = await importFile(file()).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown[0].left).toBeUndefined()
  })
})

describe('#72: operacje, przypisanie, powiązanie, bilans i jego oznaczenie zapisują się razem albo wcale', () => {
  const failures: [string, () => void][] = [
    ['zapis bilansu otwarcia (tabela tx)', () => { const add = db.tx.add.bind(db.tx); vi.spyOn(db.tx, 'add').mockImplementation(((t: any, ...r: any[]) => t?.source === 'opening' ? Promise.reject(new Error('awaria zapisu bilansu')) : add(t, ...r)) as any) }],
    ['oznaczenie bilansu przy powiązaniu (meta importLinks)', () => { const put = db.meta.put.bind(db.meta); vi.spyOn(db.meta, 'put').mockImplementation(((v: any, ...r: any[]) => v?.key === 'importLinks' && v.value.some((l: any) => l.opening) ? Promise.reject(new Error('awaria oznaczenia')) : put(v, ...r)) as any) }],
    ['zapis powiązania (meta importLinks)', () => { const put = db.meta.put.bind(db.meta); vi.spyOn(db.meta, 'put').mockImplementation(((v: any, ...r: any[]) => v?.key === 'importLinks' ? Promise.reject(new Error('awaria powiązania')) : put(v, ...r)) as any) }],
    ['zapis przypisania (meta accountAliases)', () => { const put = db.meta.put.bind(db.meta); vi.spyOn(db.meta, 'put').mockImplementation(((v: any, ...r: any[]) => v?.key === 'accountAliases' ? Promise.reject(new Error('awaria przypisania')) : put(v, ...r)) as any) }],
    ['zapis operacji (tabela tx)', () => { vi.spyOn(db.tx, 'bulkAdd').mockImplementation((() => Promise.reject(new Error('awaria operacji'))) as any) }],
    ['odczyt ręcznego stanu (tabela snapshots)', () => { vi.spyOn(db.snapshots, 'get').mockImplementation((() => Promise.reject(new Error('awaria stanu'))) as any) }],
  ]
  for (const [name, arm] of failures) it(`awaria: ${name} – cała baza jak przed próbą; ponowienie daje 10 000 zł; cofnięcie wraca do stanu początkowego`, async () => {
    const start = await dump()
    arm()
    await expect(link()).rejects.toThrow(/awaria/)
    vi.restoreAllMocks()
    expect(await dump()).toEqual(start)
    expect(await total()).toBe(10000)
    // ponowienie: pełny import z bilansem
    expect(await link()).toMatch(/2 nowych.*uzupełniono bilansem otwarcia/)
    expect(await total()).toBe(10000)
    expect((await db.tx.toArray()).filter(t => t.source === 'opening')).toHaveLength(1)
    expect(await getMeta('importLinks', [])).toMatchObject([{ from: 'Fundusz|B', to: A.key, opening: true }])
    expect(await importFile(file())).toMatch(/0 nowych.*2 już było/)
    expect(await total()).toBe(10000)
    expect(await undo()).toEqual({ removed: 2, opening: 1, left: 0 })
    const end = await dump()
    expect(end.tx).toEqual([]); expect(end.snapshots).toEqual(start.snapshots); expect(end.accounts).toEqual(start.accounts); expect(end.prices).toEqual(start.prices)
    expect(await total()).toBe(10000)
  })

  it('świadomy import bez bilansu: 500 zł, brak wpisów bilansu i oznaczenia; cofnięcie wraca do 10 000 zł', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).not.toMatch(/bilans/)
    expect(await total()).toBe(500)
    expect((await db.tx.toArray()).some(t => t.source === 'opening')).toBe(false)
    expect((await getMeta<any[]>('importLinks', []))[0].opening).toBeUndefined()
    expect(await undo()).toEqual({ removed: 2, opening: 0, left: 0 })
    expect(await total()).toBe(10000); expect(await db.tx.count()).toBe(0)
  })

  it('bilans o nieustalonym pochodzeniu (utworzony przed tą zmianą albo ręcznie) zostaje przy cofnięciu i jest wymieniony w podglądzie', async () => {
    await importFile(file(), { accounts: { 'Fundusz|B': A.key } })
    const { createOpening } = await import('../src/model')
    expect(await createOpening([A.key])).toBe(1) // jak przycisk „Utwórz bilans” albo starsza wersja: bez oznaczenia przy powiązaniu
    const p = (await previewUndo('Fundusz|B', A.key))!
    expect(p).toMatchObject({ openingOps: 0, openingStays: 1 })
    expect(await undoImportLink('Fundusz|B', A.key, p.pick, p.print)).toMatchObject({ removed: 2, opening: 0 })
    // bilans zostaje i jest uzgodniony z ręcznym stanem: 5 ABC i reszta, razem 10 000 zł
    expect((await db.tx.toArray()).filter(t => t.source === 'opening')).toHaveLength(2)
    expect(await total()).toBe(10000)
  })
})

/** #72, uwagi z 23.12 (wariant B): starsze dane – operacje z pliku na rachunku z ręcznym stanem, bez bilansu. Wycenę przywraca „Utwórz bilans”, nie cofnięcie. */
describe('#72: podgląd cofnięcia wskazuje „Utwórz bilans”, gdy rachunek ma ręczny stan i operacje bez bilansu', () => {
  const old = async () => {
    await importFile(file(), { accounts: { 'Fundusz|B': A.key } }) // bez bilansu
    await db.tx.toCollection().modify(t => { delete t.linked })
    const dep = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
    await setMeta('txEdits', { [dep.extId!]: { note: 'korekta właściciela' } })
  }

  it('cofnięcie bez zaznaczania zostawia 500 zł; podgląd podaje wycenę po bilansie (10 000 zł) i wpisy, które doda; niczego nie zapisuje', async () => {
    await old()
    expect(await total()).toBe(500)
    const before = await dump()
    const p = (await previewUndo('Fundusz|B', A.key))!
    expect([Math.round(p.now), Math.round(p.after)]).toEqual([500, 500])
    expect(p.balance).toMatchObject({ asOf: expect.stringMatching(/^2026-01-01/), items: [{ name: 'Reszta', value: 9500, currency: 'PLN' }] })
    expect(Math.round(p.balance!.after)).toBe(10000)
    expect(await dump()).toEqual(before)
  })

  it('„Utwórz bilans” bez cofania: 10 000 zł, obie operacje, korekta i dopisanie zostają; podgląd już nie proponuje bilansu; ponowny import i drugi bilans niczego nie dodają', async () => {
    await old()
    expect(await createOpening([A.key])).toBe(1)
    expect(await total()).toBe(10000)
    expect((await db.tx.toArray()).filter(t => t.source === 'csv')).toHaveLength(2)
    expect(Object.values(await getMeta<Record<string, unknown>>('txEdits', {}))).toEqual([{ note: 'korekta właściciela' }])
    expect(await importLinks()).toHaveLength(1)
    expect((await previewUndo('Fundusz|B', A.key))!.balance).toBeUndefined()
    expect(await importFile(file())).toMatch(/0 nowych/)
    expect(await createOpening([A.key])).toBe(0)
    expect(await total()).toBe(10000)
  })

  it('podgląd uwzględnia korekty wpisów: zakup poprawiony z 5 na 3 szt. – bilans doda także 2 szt. ABC', async () => {
    await old()
    const buy = (await db.tx.toArray()).find(t => t.type === 'BUY')!
    await setMeta('txEdits', { [buy.extId!]: { quantity: 3 } })
    const p = (await previewUndo('Fundusz|B', A.key))!
    expect(p.balance!.items).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Reszta', value: 9500 }), expect.objectContaining({ name: 'ABC', quantity: 2, value: 200 })]))
  })

  it('zmiana danych po podglądzie (druga karta): bilans z karty niczego nie zapisuje; z nowego podglądu zapisuje dokładnie pokazane wpisy', async () => {
    await old()
    const stale = (await previewUndo('Fundusz|B', A.key))!.balance!
    const buy = (await db.tx.toArray()).find(t => t.type === 'BUY')!
    await setMeta('txEdits', { [buy.extId!]: { quantity: 3 } })
    const before = await dump()
    await expect(createBalance(A.key, stale.print)).rejects.toBeInstanceOf(BalanceChanged)
    expect(await dump()).toEqual(before)
    const fresh = (await previewUndo('Fundusz|B', A.key))!.balance!
    expect(await createBalance(A.key, fresh.print)).toBe(fresh.items.length)
    expect(await total()).toBe(Math.round(fresh.after))
    await expect(createBalance(A.key, fresh.print)).rejects.toBeInstanceOf(BalanceChanged) // drugi raz niczego nie dodaje
  })

  it('dopisanie z bilansem (nowe importy): podgląd nie proponuje bilansu', async () => {
    await link()
    expect((await previewUndo('Fundusz|B', A.key))!.balance).toBeUndefined()
  })
})
