import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualReport, snapshotPrices } from '../src/core/manualReport'
import { openingChanges } from '../src/core/opening'
import type { Account } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta, exportAll } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { buildModel } = await import('../src/model')
const { performance } = await import('../src/core/performance')

// #71 etap C, przykład audytora (T02): ręcznie 9500 zł pozostałych aktywów + 5 szt. ABC po 100 zł = 10 000 zł; CSV innej instytucji z tym samym funduszem.
const A: Account = { key: 'Własny|A', broker: 'Własny', number: 'A', label: 'Mój rachunek', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n2026-01-01;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const file = (name = 'fundusz.csv') => new File([CSV], name)
const total = async () => { const m = await buildModel(); return Math.round(performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-01-02T12:00:00Z', m.reports).endValue) }

let rest = ''
beforeEach(async () => {
  await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()])
  await db.accounts.put(A)
  const rows = [{ kind: 'amount' as const, symbol: '', name: 'Reszta', quantity: 1, price: 9500, currency: 'PLN', cost: null },
    { kind: 'units' as const, symbol: 'ABC', name: 'ABC', quantity: 5, price: 100, currency: 'PLN', cost: null }]
  const snap = buildManualReport(A, '2026-01-01', rows, null, undefined, '2026-01-02')
  rest = snap.positions[0].symbol // #106 B: aktywo kwotowe ma własny identyfikator, nie symbol z nazwy
  await db.snapshots.put(snap)
  await db.prices.bulkPut(snapshotPrices(snap).map(p => ({ ...p, asOf: '2026-01-01', source: 'ręcznie' }))) // tak jak formularz stanu: ABC 100 zł i kwota aktywa pod jego identyfikatorem
})

describe('#71 C: import proponuje dopisanie do rachunku dodanego ręcznie', () => {
  it('nowy rachunek w pliku + rachunek ręczny w aplikacji: import wstrzymany, nic nie zapisano', async () => {
    expect(await total()).toBe(10000)
    const e = await importFile(file()).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown).toMatchObject([{ key: 'Fundusz|B', rows: 2, symbols: ['ABC'] }])
    expect(e.manual).toMatchObject([{ key: A.key, stateAsOf: '2026-01-01', positions: 2, hasHistory: false }])
    expect(await db.tx.count()).toBe(0); expect(await db.accounts.count()).toBe(1)
  })

  it('„osobny rachunek”: 10 500 zł, ponowny import nie pyta i nic nie dubluje', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' } })).toMatch(/2 nowych/)
    expect(await total()).toBe(10500)
    expect(await importFile(file())).toMatch(/0 nowych.*2 już było/)
    expect(await total()).toBe(10500); expect(await getMeta('accountAliases', {})).toEqual({})
  })

  it('„dopisz do ręcznego”: operacje na rachunku ręcznym, po bilansie otwarcia 5 sztuk i 10 000 zł; ponowny import bez pytania i bez zmian', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).toMatch(/2 nowych.*dopisano do: Mój rachunek/)
    expect(await db.accounts.count()).toBe(1)
    expect((await db.tx.toArray()).every(t => t.account === A.key)).toBe(true)
    expect(await getMeta('accountAliases', {})).toEqual({ 'Fundusz|B': A.key })
    // do czasu bilansu otwarcia pozycje spoza pliku nie wchodzą do wartości (opisane na karcie wyboru)
    expect(await total()).toBe(500)
    // bilans otwarcia z banera uzgodnienia: dopisuje tylko to, czego nie ma w pliku (9500 zł), funduszu nie podwaja
    const ch = openingChanges((await db.snapshots.get(A.key))!, await db.tx.toArray(), true)
    expect(ch.add.map(t => [t.symbol, t.quantity])).toEqual([[rest, 1]])
    expect(rest).toMatch(/^@/)
    await db.tx.bulkAdd(ch.add)
    const m = await buildModel()
    expect(m.holdings.find(h => h.symbol === 'ABC')!.quantity).toBe(5)
    expect(await total()).toBe(10000)
    expect(await importFile(file('fundusz-ponownie.csv'))).toMatch(/0 nowych/)
    expect(await total()).toBe(10000)
  })

  it('T02: porównanie wycen przed zapisem – dziś 10 000, osobno 10 500, dopisanie z bilansem 10 000, bez bilansu 500 (9500 poza sumą); podgląd niczego nie zapisuje', async () => {
    const { previewAccountChoice } = await import('../src/importLink')
    const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }
    const e = await importFile(file()).catch(x => x)
    expect(e.draft.map((t: any) => [t.account, t.type, t.symbol ?? null])).toEqual([['Fundusz|B', 'DEPOSIT', null], ['Fundusz|B', 'BUY', 'ABC']])
    const before = await dump()
    const p = await previewAccountChoice({ key: 'Fundusz|B', broker: 'Fundusz', number: 'B', draft: e.draft, targets: [{ key: A.key, label: A.label }] })
    expect(Math.round(p.now)).toBe(10000)
    expect(Math.round(p.separate)).toBe(10500)
    expect(p.targets.map(t => [t.key, Math.round(t.reconciled), Math.round(t.joined), Math.round(t.excluded)])).toEqual([[A.key, 10000, 500, 9500]])
    expect(await dump()).toEqual(before)
  })

  it('T02: dopisanie z bilansem od razu daje 10 000 i 5 sztuk; ponowny import bez zmian; cofnięcie samego powiązania przywraca stan sprzed importu z opisami', async () => {
    const { importLinks, undoImportLink, previewUndo } = await import('../src/importLink')
    const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }
    const start = await dump()
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key }, opening: [A.key] })).toMatch(/uzupełniono bilansem otwarcia/)
    expect(await total()).toBe(10000)
    expect((await buildModel()).holdings.find(h => h.symbol === 'ABC')!.quantity).toBe(5)
    expect((await db.tx.toArray()).filter(t => t.source === 'csv').map(t => t.origin)).toEqual(['Fundusz|B', 'Fundusz|B'])
    const linked = await dump()
    expect(await importFile(file('fundusz-ponownie.csv'))).toMatch(/0 nowych/)
    expect(await total()).toBe(10000)
    // plik o innej nazwie potwierdza te same operacje: zmienia się tylko ich pochodzenie w dzienniku importów
    const plain = (rows: any[]) => rows.map(({ imports: _i, ...t }) => t)
    expect(plain((await dump()).tx)).toEqual(plain(linked.tx))
    expect(await importLinks()).toMatchObject([{ from: 'Fundusz|B', to: A.key, toLabel: 'Mój rachunek', ops: 2, unsure: 0, opening: true }])
    const pv = await previewUndo('Fundusz|B', A.key)
    expect([Math.round(pv!.now), Math.round(pv!.after)]).toEqual([10000, 10000])
    expect(pv).toMatchObject({ openingOps: 1, kept: 0, uncertain: [] })
    expect(await undoImportLink('Fundusz|B', A.key, pv!.pick, pv!.print)).toEqual({ removed: 2, opening: 1, left: 0 })
    expect(await total()).toBe(10000)
    const after = await dump()
    // operacje, ręczny stan z opisami, ceny i przypisania jak przed importem; zostaje tylko pusta lista powiązań i rejestr importu
    expect(after.tx).toEqual([])
    expect(after.snapshots).toEqual(start.snapshots)
    expect(after.prices).toEqual(start.prices)
    expect(await getMeta('accountAliases', {})).toEqual({})
    expect(await getMeta('importLinks', null)).toEqual([])
    // następny import pyta ponownie
    expect(await importFile(file()).catch(x => x)).toBeInstanceOf(ImportNeedsAccount)
  })

  it('T02: cofnięcie powiązania zachowuje późniejsze niezależne korekty – ręczną operację na tym rachunku, korektę ceny i operacje innego rachunku', async () => {
    const { undoImportLink, previewUndo, importLinks } = await import('../src/importLink')
    await importFile(file(), { accounts: { 'Fundusz|B': A.key }, opening: [A.key] })
    // późniejsze, niezależne zmiany: wpłata ręczna 200 na A, osobny rachunek C z wpłatą 300, korekta ceny ABC na 110
    await db.tx.add({ account: A.key, date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 200, source: 'manual', note: 'korekta późniejsza' })
    await db.accounts.put({ key: 'Inny|C', broker: 'Inny', number: 'C', label: 'Inny C', wrapper: 'Zwykły' } as any)
    await db.tx.add({ account: 'Inny|C', date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 300, source: 'manual' })
    const abc = (await db.prices.toArray()).find(p => p.symbol === 'ABC')!
    await db.prices.put({ ...abc, price: 110 })
    expect(await total()).toBe(10000 + 200 + 300 + 50)
    expect(await importLinks()).toMatchObject([{ ops: 2, unsure: 0 }])
    const pv = await previewUndo('Fundusz|B', A.key)
    expect([Math.round(pv!.now), Math.round(pv!.after)]).toEqual([10550, 10550])
    expect(pv).toMatchObject({ openingOps: 0, kept: 1 })
    expect(await undoImportLink('Fundusz|B', A.key, pv!.pick, pv!.print)).toEqual({ removed: 2, opening: 0, left: 0 })
    expect(await total()).toBe(10550)
    const left = await db.tx.toArray()
    expect(left.filter(t => t.source === 'csv')).toEqual([])
    expect(left.filter(t => t.source === 'manual').map(t => [t.account, t.amount, t.note ?? null])).toEqual([[A.key, 200, 'korekta późniejsza'], ['Inny|C', 300, null]])
    // bilans zostaje i przejmuje fundusz z ręcznego stanu: 5 sztuk ABC i reszta
    expect(left.filter(t => t.source === 'opening').map(t => [t.symbol, t.quantity]).sort()).toEqual([[rest, 1], ['ABC', 5]].sort())
    expect((await buildModel()).holdings.find(h => h.symbol === 'ABC')!.quantity).toBe(5)
    expect((await db.prices.toArray()).find(p => p.symbol === 'ABC')!.price).toBe(110)
  })

  it('T02: dopisanie bez bilansu (500) i cofnięcie – z powrotem 10 000; cofnięcie nieistniejącego powiązania niczego nie zmienia', async () => {
    const { undoImportLink, previewUndo } = await import('../src/importLink')
    await importFile(file(), { accounts: { 'Fundusz|B': A.key } })
    expect(await total()).toBe(500)
    const pv = await previewUndo('Fundusz|B', A.key)
    expect(await undoImportLink('Fundusz|B', A.key, pv!.pick, pv!.print)).toEqual({ removed: 2, opening: 0, left: 0 })
    expect(await total()).toBe(10000)
    expect(await db.tx.count()).toBe(0)
    await expect(undoImportLink('Fundusz|B', A.key, pv!.pick, pv!.print)).rejects.toThrow(/już nie ma/)
  })

  it('bez rachunków ręcznych nic się nie zmienia: nowy rachunek powstaje bez pytania', async () => {
    await db.accounts.clear(); await db.snapshots.clear()
    expect(await importFile(file())).toMatch(/2 nowych/)
    expect((await db.accounts.toArray()).map(a => a.key)).toEqual(['Fundusz|B'])
  })

  it('zapamiętany cel w archiwum albo usunięty: wraca pytanie zamiast zapisu w ciemno', async () => {
    await setMeta('accountAliases', { 'Fundusz|B': 'Nie|ma' })
    expect(await importFile(file()).catch(x => x)).toBeInstanceOf(ImportNeedsAccount)
    await db.accounts.update(A.key, { archived: '2026-01-01' })
    await setMeta('accountAliases', { 'Fundusz|B': A.key })
    // #71 (weryfikacja 18.12): jedyny rachunek ręczny jest w archiwum – to utrata celu, nie pierwszy import; pytanie zamiast nowego rachunku
    const held = await importFile(file()).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.unknown[0].lost).toMatchObject({ key: A.key, archived: '2026-01-01' })
    expect(await db.tx.count()).toBe(0)
  })

  it('#71: ponowny import po archiwizacji celu nie liczy pliku drugi raz; przywrócenie celu i jawny osobny rachunek działają', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).toMatch(/2 nowych/)
    await db.accounts.update(A.key, { archived: '2026-06-01' })
    const held = await importFile(file()).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.unknown[0].lost.ops).toBe(2)
    expect(await db.tx.count()).toBe(2)
    expect((await db.accounts.toArray()).map(a => a.key)).toEqual([A.key])
    // przywrócenie celu: plik znów trafia w to samo miejsce, bez pytania i bez nowych wpisów
    await db.accounts.update(A.key, { archived: undefined })
    expect(await importFile(file())).toMatch(/0 nowych/)
    // jawna decyzja „osobny rachunek” po utracie celu: zapis i zapamiętanie nowego wyboru
    await db.accounts.update(A.key, { archived: '2026-06-01' })
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' } })).toMatch(/2 nowych/)
    expect((await getMeta('accountAliases', {}) as any)['Fundusz|B']).toBe('Fundusz|B')
    expect(await importFile(file())).toMatch(/0 nowych/)
  })
})

// #71 B (3/4 audytora, 19.12): rachunek z pliku ISTNIEJE, a zapamiętane przypisanie kieruje plik na inny rachunek.
describe('#71 B: sprzeczne przypisanie rachunku – import wstrzymany, odpowiedź użytkownika respektowana', () => {
  const B: Account = { key: 'Fundusz|B', broker: 'Fundusz', number: 'B', label: 'Fundusz B', wrapper: 'Zwykły', currency: 'PLN' }
  const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
  const R500 = '2026-03-10;Fundusz;B;DEPOSIT;;;;PLN;;500\n', R300 = '2026-04-10;Fundusz;B;DEPOSIT;;;;PLN;;300\n'
  const f = (text: string, name = 'wplaty.csv') => new File([H + text], name)
  const sums = async () => { const tx = await db.tx.toArray(); const of = (a: string) => tx.filter(t => t.account === a).map(t => t.amount).sort((x, y) => x - y); return { A: of(A.key), B: of(B.key), total: tx.reduce((x, t) => x + t.amount, 0) } }
  const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.stringify(e) }
  beforeEach(async () => {
    // starsze dane: wpłata 500 zł dopisana do A wyborem B → A; potem w aplikacji istnieje także rachunek B
    expect(await importFile(f(R500), { accounts: { [B.key]: A.key } })).toMatch(/1 nowych/)
    await db.accounts.put(B)
    expect(await getMeta('accountAliases', {})).toEqual({ [B.key]: A.key })
  })

  it('bez decyzji: import wstrzymany przed zapisem; karta dostaje oba rachunki, liczby operacji i wiersze już zapisane na dawnym celu; dane i przypisania identyczne', async () => {
    const before = await dump()
    const held = await importFile(f(R500 + R300)).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.message).toMatch(/wcześniej dopisywany do innego rachunku/)
    expect(held.unknown).toMatchObject([{ key: B.key, rows: 2, suggest: A.key, conflict: { key: A.key, label: 'Mój rachunek', ops: 1, own: 0, ownLabel: 'Fundusz B', overlap: [{ row: 2, onBoth: false }] } }])
    expect(held.unknown[0].conflict.overlap[0].text).toMatch(/2026-03-10 DEPOSIT 500 PLN/)
    expect(held.manual.map((m: any) => m.key)).toEqual([A.key])
    expect(await dump()).toBe(before) // anulowanie = nic nie zrobić: dane i przypisania bez zmian
    expect(await sums()).toMatchObject({ A: [500], B: [], total: 500 })
  })

  it('A w archiwum: to samo pytanie, dawny cel bez możliwości wyboru', async () => {
    await db.accounts.update(A.key, { archived: '2026-05-01' })
    const held = await importFile(f(R500 + R300)).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.unknown[0]).toMatchObject({ conflict: { key: A.key, archived: '2026-05-01', overlap: [{ row: 2 }] } }); expect(held.unknown[0].suggest).toBeUndefined()
    expect(held.manual).toEqual([])
    // jawne A przy celu w archiwum nie przechodzi po cichu na B
    expect(await importFile(f(R500 + R300), { accounts: { [B.key]: A.key } }).catch(x => x)).toBeInstanceOf(ImportNeedsAccount)
    expect(await sums()).toMatchObject({ A: [500], B: [] })
  })

  it('jawny wybór A jest respektowany (dziś wygrywał istniejący B): 800 zł, przypisanie zostaje B → A, ponowienie nie pyta i nic nie dopisuje', async () => {
    expect(await importFile(f(R500 + R300), { accounts: { [B.key]: A.key } })).toMatch(/1 nowych transakcji \(z 2\).*1 już było/)
    expect(await sums()).toMatchObject({ A: [300, 500], B: [], total: 800 })
    expect(await getMeta('accountAliases', {})).toEqual({ [B.key]: A.key })
    expect(await getMeta('importChoices', null)).toEqual({ aliasKept: [B.key], skipped: [] })
    expect(await importFile(f(R500 + R300))).toMatch(/0 nowych.*2 już było/)
    expect(await sums()).toMatchObject({ total: 800 })
    expect((await exportAll() as any).settings.importChoices).toEqual({ aliasKept: [B.key], skipped: [] }) // decyzja jest w kopii
  })

  it('„osobno na B”: zbieżny wiersz domyślnie niezapisany (800 zł), pominięcie zapamiętane – ponowny import go nie dopisuje', async () => {
    const held = await importFile(f(R500 + R300)).catch(x => x)
    const id = held.unknown[0].conflict.overlap[0].id
    expect(await importFile(f(R500 + R300), { accounts: { [B.key]: B.key } })).toMatch(/1 nowych transakcji \(z 2\).*1 pominięto jako zapisane na innym rachunku.*1 do sprawdzenia|1 nowych transakcji \(z 2\).*1 pominięto jako zapisane na innym rachunku/)
    expect(await sums()).toMatchObject({ A: [500], B: [300], total: 800 })
    expect(await getMeta('accountAliases', {})).toEqual({ [B.key]: B.key }) // zmiana przypisania tylko po jawnej decyzji
    expect(await getMeta('importChoices', null)).toEqual({ aliasKept: [], skipped: [id] })
    expect((await db.issues.toArray()).filter(i => /pominięty/.test(i.reason ?? '')).length).toBe(1) // pominięty wiersz jest w rejestrze z propozycją dodania
    // ponowienie: bez pytania, bez nowych wpisów, pominięcie nadal obowiązuje
    expect(await importFile(f(R500 + R300))).toMatch(/0 nowych.*1 już było.*1 pominięto/)
    expect(await sums()).toMatchObject({ A: [500], B: [300], total: 800 })
  })

  describe('audyt po #150: wpis na dawnym celu pochodzi ze starszej kopii z innej strefy czasowej (inna godzina, stary identyfikator)', () => {
    beforeEach(async () => {
      // wiersz „2026-03-10” (południe) zapisany kiedyś w Tokio: 03:00 UTC zamiast 11:00 UTC, bez znacznika czasu polskiego
      await db.tx.toCollection().modify(t => { t.date = '2026-03-10T03:00:00.000Z'; t.extId = 'csv2:stary:1'; delete t.clock; t.batch = 'stara-kopia' })
    })
    it('karta pokazuje wiersz jako już zapisany na dawnym celu (z inną godziną); „osobno na B” daje 800 zł, nie 1300; ponowienie niczego nie dopisuje', async () => {
      const before = await dump()
      const held = await importFile(f(R500 + R300)).catch(x => x)
      expect(held).toBeInstanceOf(ImportNeedsAccount)
      expect(held.unknown[0].conflict.overlap).toMatchObject([{ row: 2, onBoth: false, shifted: true }])
      expect(held.unknown[0].conflict.overlap[0].text).toMatch(/2026-03-10 DEPOSIT 500 PLN \(zapisany z inną godziną: 2026-03-10 03:00 UTC\)/)
      expect(await dump()).toBe(before)
      expect(await importFile(f(R500 + R300), { accounts: { [B.key]: B.key } })).toMatch(/1 nowych transakcji \(z 2\).*1 pominięto jako zapisane na innym rachunku/)
      expect(await sums()).toMatchObject({ A: [500], B: [300], total: 800 })
      expect(await importFile(f(R500 + R300))).toMatch(/0 nowych/)
      expect(await sums()).toMatchObject({ A: [500], B: [300], total: 800 })
      expect((await db.tx.get({ account: A.key }))!.date).toBe('2026-03-10T03:00:00.000Z') // stary wpis nie jest przesuwany
    })
    it('jawne potwierdzenie, że to odrębna operacja, zapisuje ją: 1300 zł tylko świadomie', async () => {
      const held = await importFile(f(R500 + R300)).catch(x => x)
      await importFile(f(R500 + R300), { accounts: { [B.key]: B.key }, distinct: [held.unknown[0].conflict.overlap[0].id] })
      expect(await sums()).toMatchObject({ A: [500], B: [300, 500], total: 1300 })
    })
    it('wybór „dalej na A”: wiersz o innej godzinie nie jest dopisany drugi raz bez decyzji (800 zł), trafia do rejestru z propozycją', async () => {
      const msg = await importFile(f(R500 + R300), { accounts: { [B.key]: A.key } })
      expect(msg).toMatch(/1 nowych transakcji \(z 2\)/)
      expect(msg).toMatch(/1 wstrzymano jako możliwe powtórzenie z inną godziną/)
      expect(await sums()).toMatchObject({ A: [300, 500], B: [], total: 800 })
    })
  })

  it('„osobno na B” z jawnym potwierdzeniem zbieżnego wiersza jako odrębnej operacji: 1300 zł', async () => {
    const held = await importFile(f(R500 + R300)).catch(x => x)
    const id = held.unknown[0].conflict.overlap[0].id
    expect(await importFile(f(R500 + R300), { accounts: { [B.key]: B.key }, distinct: [id] })).toMatch(/2 nowych/)
    expect(await sums()).toMatchObject({ A: [500], B: [300, 500], total: 1300 })
    expect(await getMeta('importChoices', null)).toBeNull()
    expect(await importFile(f(R500 + R300))).toMatch(/0 nowych.*2 już było/)
  })

  it('B ma już własne operacje: karta je liczy; wybór B dopisuje tylko nowy wiersz, wybór A zostawia B nietknięte', async () => {
    await db.tx.add({ account: B.key, date: '2026-02-01T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 50, source: 'manual' })
    const held = await importFile(f(R500 + R300)).catch(x => x)
    expect(held.unknown[0].conflict).toMatchObject({ ops: 1, own: 1 })
    expect(await importFile(f(R500 + R300), { accounts: { [B.key]: B.key } })).toMatch(/1 nowych/)
    expect(await sums()).toMatchObject({ A: [500], B: [50, 300], total: 850 })
  })

  it('identyczne, odrębne wiersze z jednego pliku nie giną – ani przy A, ani przy B', async () => {
    // plik: wpłata 500 dwa razy (druga to odrębna operacja) i dwie identyczne wpłaty 300
    const text = R500 + R500 + R300 + R300
    const held = await importFile(f(text)).catch(x => x)
    expect(held.unknown[0].conflict.overlap.map((o: any) => o.row)).toEqual([2]) // na A jest tylko pierwsze wystąpienie
    expect(await importFile(f(text), { accounts: { [B.key]: B.key } })).toMatch(/3 nowych transakcji \(z 4\)/)
    expect(await sums()).toMatchObject({ A: [500], B: [300, 300, 500], total: 1600 })
    expect(await importFile(f(text))).toMatch(/0 nowych/)
    expect(await sums()).toMatchObject({ total: 1600 })
  })

  it('identyczne wiersze przy wyborze A: trzy nowe na A, ponowienie bez zmian', async () => {
    const text = R500 + R500 + R300 + R300
    expect(await importFile(f(text), { accounts: { [B.key]: A.key } })).toMatch(/3 nowych transakcji \(z 4\).*1 już było/)
    expect(await sums()).toMatchObject({ A: [300, 300, 500, 500], B: [], total: 1600 })
    expect(await importFile(f(text))).toMatch(/0 nowych.*4 już było/)
  })

  it('wcześniejsze podwojenie (wiersz już na A i na B) jest wskazane na karcie, bez usuwania czegokolwiek', async () => {
    await setMeta('accountAliases', {}) // stan po starszej wersji: przypisanie nadpisane, wiersz dopisany także na B
    expect(await importFile(f(R500))).toMatch(/1 nowych/)
    await setMeta('accountAliases', { [B.key]: A.key })
    const held = await importFile(f(R500 + R300)).catch(x => x)
    expect(held.unknown[0].conflict).toMatchObject({ ops: 1, own: 1, overlap: [{ row: 2, onBoth: true }] })
    expect(await sums()).toMatchObject({ A: [500], B: [500] })
  })

  it('kontrola: historia od początku na B (B → B) – bez pytania, jak dotąd', async () => {
    await db.tx.clear(); await setMeta('accountAliases', { [B.key]: B.key })
    expect(await importFile(f(R500))).toMatch(/1 nowych/)
    expect(await importFile(f(R500 + R300))).toMatch(/1 nowych.*1 już było/)
    expect(await sums()).toMatchObject({ A: [], B: [300, 500] })
  })
})
