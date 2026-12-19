/** Audyt #72: równoległe importy nie gubią przypisań rachunków; kontrola rachunku raz na rachunek z pliku, nie raz na wiersz. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta, exportAll } = await import('../src/db')
const { importFile, ImportAliasConflict } = await import('../src/importer')

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const csv = (text: string, name: string) => new File([H + text], name)
const manual = (k: string) => ({ key: `Dom|${k}`, broker: 'Dom', number: k, label: `Ręczny ${k}`, wrapper: 'Zwykły', manual: true, currency: 'PLN' })
const A = manual('A'), B = manual('B')
const X = () => csv('2026-03-01;X;1;DEPOSIT;;;;PLN;;100\n', 'x.csv'), Y = () => csv('2026-03-02;Y;1;DEPOSIT;;;;PLN;;200\n', 'y.csv')
/** Pełny eksport bez czasu wygenerowania. */
const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await db.accounts.bulkPut([A, B] as any)
})
afterEach(() => vi.restoreAllMocks())

describe('#72: równoległe importy i mapa przypisań', () => {
  it('próba audytora: dwa pliki naraz, X → A i Y → B – oba przypisania i obie operacje zostają (5 powtórzeń)', async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.all([db.tx.clear(), db.meta.clear(), db.issues.clear()])
      const out = await Promise.all([importFile(X(), { accounts: { 'X|1': A.key } }), importFile(Y(), { accounts: { 'Y|1': B.key } })])
      expect(out.every(o => /1 nowych/.test(o))).toBe(true)
      expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key, 'Y|1': B.key })
      expect((await db.tx.toArray()).map(t => [t.account, t.amount]).sort()).toEqual([[A.key, 100], [B.key, 200]])
    }
  })

  it('audyt po #150: ten sam plik na dwóch kartach, wybory A i B zatwierdzone po kolei – druga decyzja zapadła na nieaktualnym stanie i nie zapisuje', async () => {
    const { ImportNeedsAccount } = await import('../src/importer')
    // obie karty wyświetlają pytanie, gdy rachunek X nie ma jeszcze przypisania
    const card1 = await importFile(X()).catch(x => x), card2 = await importFile(X()).catch(x => x)
    expect(card1).toBeInstanceOf(ImportNeedsAccount)
    expect(card1.seen).toEqual({ 'X|1': null })
    expect(await importFile(X(), { accounts: { 'X|1': A.key }, seen: card1.seen })).toMatch(/1 nowych/)
    const before = await dump()
    const second = await importFile(X(), { accounts: { 'X|1': B.key }, seen: card2.seen }).catch(x => x)
    expect(second).toBeInstanceOf(ImportAliasConflict)
    expect(second.message).toMatch(/Nic nie zapisano/)
    expect(await dump()).toEqual(before)
    expect((await db.tx.toArray()).map(t => [t.account, t.amount])).toEqual([[A.key, 100]])
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key })
    // ta sama decyzja co w pierwszej karcie nie jest sprzecznością: druga karta kończy bez nowych wpisów
    expect(await importFile(X(), { accounts: { 'X|1': A.key }, seen: card2.seen })).toMatch(/0 nowych/)
    // ponowne uzgodnienie: po odświeżeniu pytania (nowy stan widziany) świadoma zmiana na B jest możliwa
    await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X 1', wrapper: 'Zwykły' } as any)
    const again = await importFile(X()).catch(x => x)
    expect(again).toBeInstanceOf(ImportNeedsAccount)
    expect(again.seen).toEqual({ 'X|1': A.key })
  })

  it('sprzeczne wybory dla tego samego rachunku z pliku: drugi zapis przerwany z pytaniem, jego operacje nie są zapisane; stan jak po samym pierwszym imporcie', async () => {
    const X2 = () => csv('2026-03-05;X;1;DEPOSIT;;;;PLN;;999\n', 'x2.csv')
    const res = await Promise.allSettled([importFile(X(), { accounts: { 'X|1': A.key } }), importFile(X2(), { accounts: { 'X|1': B.key } })])
    expect(res.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const lost = res.find(r => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toBeInstanceOf(ImportAliasConflict)
    expect(String(lost.reason.message)).toMatch(/inny import przypisał rachunek X\|1 .* Nic nie zapisano – zaimportuj plik ponownie/)
    const won = res[0].status === 'fulfilled' ? [A.key, 100] : [B.key, 999]
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': won[0] })
    expect((await db.tx.toArray()).map(t => [t.account, t.amount])).toEqual([won])
    // porównanie pełnych eksportów: to samo, co po samym zwycięskim imporcie na czystej bazie
    const after = await dump()
    await Promise.all(db.tables.map(t => t.clear())); await db.accounts.bulkPut([A, B] as any)
    await (won[0] === A.key ? importFile(X(), { accounts: { 'X|1': A.key } }) : importFile(X2(), { accounts: { 'X|1': B.key } }))
    const alone = await dump()
    const strip = (d: any) => ({ ...d, tx: d.tx.map(({ id: _id, batch: _b, ...t }: any) => t), issues: d.issues.map(({ id: _id, ...x }: any) => x) })
    expect(strip(after)).toEqual(strip(alone))
  })

  it('ten sam wybór w dwóch równoległych importach nie jest sprzecznością', async () => {
    const X2 = () => csv('2026-03-05;X;1;DEPOSIT;;;;PLN;;999\n', 'x2.csv')
    await Promise.all([importFile(X(), { accounts: { 'X|1': A.key } }), importFile(X2(), { accounts: { 'X|1': A.key } })])
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key })
    expect((await db.tx.toArray()).map(t => [t.account, t.amount]).sort((a, b) => +a[1]! - +b[1]!)).toEqual([[A.key, 100], [A.key, 999]])
  })

  it('import idący za zapamiętanym przypisaniem i równoległa jawna zmiana tego przypisania: wynik zawsze zgodny z jakąś kolejnością, nigdy operacja na celu sprzecznym z mapą w chwili zapisu', async () => {
    await setMeta('accountAliases', { 'X|1': A.key })
    const X2 = () => csv('2026-03-05;X;1;DEPOSIT;;;;PLN;;999\n', 'x2.csv')
    // pierwszy: bez decyzji, idzie za zapamiętanym X → A; drugi: jawnie zmienia na B
    const res = await Promise.allSettled([importFile(X()), importFile(X2(), { accounts: { 'X|1': B.key } })])
    const alias = await getMeta<Record<string, string>>('accountAliases', {})
    const rows = (await db.tx.toArray()).map(t => [t.account, t.amount]).sort((a, b) => +a[1]! - +b[1]!)
    expect(alias).toEqual({ 'X|1': B.key })
    if (res.every(r => r.status === 'fulfilled')) expect(rows).toEqual([[A.key, 100], [B.key, 999]]) // kolejność: najpierw stary cel, potem zmiana
    else { // zmiana zapisała się pierwsza: import oparty na starym odczycie został przerwany
      expect((res[0] as PromiseRejectedResult).reason).toBeInstanceOf(ImportAliasConflict)
      expect(rows).toEqual([[B.key, 999]])
    }
  })

  it('odczyt mapy sprzed transakcji nie nadpisuje zmiany zapisanej w międzyczasie: zapis przerwany, baza bez zmian', async () => {
    await setMeta('accountAliases', { 'X|1': A.key })
    // w chwili zapisu operacji mapa wskazuje już B (zmiana z innej karty po odczycie tego importu)
    const add = db.tx.bulkAdd.bind(db.tx)
    vi.spyOn(db.tx, 'bulkAdd').mockImplementationOnce((async (rows: any) => { await db.meta.put({ key: 'accountAliases', value: { 'X|1': B.key } }); return add(rows) }) as any)
    await expect(importFile(X())).rejects.toBeInstanceOf(ImportAliasConflict)
    expect(await db.tx.count()).toBe(0)
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key }) // zapis z wnętrza przerwanej transakcji też się cofnął
  })

  it('awaria zapisu przypisania i ponowienie: eksport po awarii bez zmian, po ponowieniu jedna operacja i przypisanie', async () => {
    const before = await dump()
    vi.spyOn(db.meta, 'put').mockRejectedValueOnce(new Error('awaria powiązania'))
    await expect(importFile(X(), { accounts: { 'X|1': A.key } })).rejects.toThrow(/awaria powiązania/)
    expect(await dump()).toEqual(before)
    await importFile(X(), { accounts: { 'X|1': A.key } })
    expect(await db.tx.count()).toBe(1)
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key })
  })
})

describe('#72: kontrola rachunku raz na rachunek z pliku', () => {
  it('10 tys. wierszy na 5 nowych rachunkach: 10 odczytów rachunku (5 kontroli istnienia + 5 kontroli archiwum) zamiast 10 005; drugi import tego samego pliku – 5', async () => {
    await db.accounts.clear() // bez rachunków ręcznych: nowe rachunki powstają bez pytania
    const text = [...Array(10_000)].map((_, i) => `2026-${String(i % 12 + 1).padStart(2, '0')}-${String(i % 28 + 1).padStart(2, '0')};Bank;R${i % 5};DEPOSIT;;;;PLN;;${i + 1}`).join('\n') + '\n'
    const get = vi.spyOn(db.accounts, 'get')
    const t0 = Date.now()
    expect(await importFile(csv(text, 'duzy.csv'))).toMatch(/10000 nowych/)
    const ms = Date.now() - t0
    expect(get.mock.calls.length).toBe(10)
    expect((await db.accounts.toArray()).map(a => a.key).sort()).toEqual(['Bank|R0', 'Bank|R1', 'Bank|R2', 'Bank|R3', 'Bank|R4'])
    get.mockClear()
    expect(await importFile(csv(text, 'duzy.csv'))).toMatch(/0 nowych.*10000 już było/)
    expect(get.mock.calls.length).toBe(5)
    console.log(`#72 pomiar: import 10 000 wierszy / 5 rachunków: ${ms} ms, odczytów rachunku: 10 (przed zmianą 10 005)`)
  }, 240_000) // baza testowa (fake-indexeddb) czyta 10 tys. wpisów przez indeks ok. 25 s na zapytanie; limit z zapasem na wolniejszą maszynę CI

  it('wiersze przekierowane na istniejący rachunek nie tworzą rachunku z pliku; rachunek w archiwum nadal odrzuca nowe operacje', async () => {
    await importFile(X(), { accounts: { 'X|1': A.key } })
    expect((await db.accounts.toArray()).map(a => a.key).sort()).toEqual([A.key, B.key])
    await db.accounts.update(A.key, { archived: '2026-06-01' } as any)
    const before = await dump()
    await expect(importFile(csv('2026-03-09;X;1;DEPOSIT;;;;PLN;;5\n', 'x3.csv'))).rejects.toThrow()
    expect(await dump()).toEqual(before)
  })
})
