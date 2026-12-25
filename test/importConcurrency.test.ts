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
    const strip = (raw: any) => { const d = JSON.parse(JSON.stringify(raw).replace(/"at":"[^"]+","batches"/g, '"at":"","batches"')); const names = (j: any) => (j?.entries ?? []).map((e: any) => [e.file, e.added, e.same]); return { ...d, importJournal: names(d.importJournal), tx: d.tx.map(({ id: _id, batch: _b, imports: _i, ...t }: any) => t), issues: d.issues.map(({ id: _id, ...x }: any) => x) } }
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

describe('#72: rachunek z pliku powstaje po wyświetleniu pytania (audyt f73a015)', () => {
  const X500 = () => csv('2026-03-01;X;1;DEPOSIT;;;;PLN;;500\n', 'x500.csv'), X700 = () => csv('2026-03-03;X;1;DEPOSIT;;;;PLN;;700\n', 'x700.csv')
  const rows = async () => (await db.tx.toArray()).map(t => [t.account, t.amount]).sort((a, b) => +a[1]! - +b[1]! || String(a[0]).localeCompare(String(b[0])))
  const ask = async (f: File) => { const { ImportNeedsAccount } = await import('../src/importer'); const c = await importFile(f).catch(x => x); expect(c).toBeInstanceOf(ImportNeedsAccount); return c as InstanceType<typeof ImportNeedsAccount> }
  const go = (f: File, c: { seen: Record<string, string | null>; existed: string[] }, to: string, distinct: string[] = []) => importFile(f, { accounts: { 'X|1': to }, seen: c.seen, existed: c.existed, distinct })

  it('różne kwoty, pierwsza karta: osobny X, druga: dopisz do A – druga nie zapisuje na X, pyta ponownie z aktualnymi celami; po ponownym wyborze A wpłata jest na A', async () => {
    const { ImportNeedsAccount } = await import('../src/importer')
    const c1 = await ask(X500()), c2 = await ask(X700())
    expect(c1.existed).toEqual([])
    expect(await go(X500(), c1, 'X|1')).toMatch(/1 nowych/)
    const before = await dump()
    const again = await go(X700(), c2, A.key).catch(x => x)
    expect(again).toBeInstanceOf(ImportNeedsAccount)
    expect(again.message).toMatch(/powstał w aplikacji po wyświetleniu pytania/)
    expect(again.unknown[0].appeared).toEqual({ label: 'X …1', ops: 1, overlap: [] })
    expect(again.existed).toEqual(['X|1'])
    expect(again.manual.map((m: any) => m.key)).toEqual([A.key, B.key])
    expect(await dump()).toEqual(before) // pytanie niczego nie zapisało
    // ponowiony wybór na odświeżonej karcie: użytkownik widzi, że X istnieje, i świadomie dopisuje do A
    expect(await go(X700(), again, A.key)).toMatch(/1 nowych.*dopisano do: Ręczny A/)
    expect(await rows()).toEqual([['X|1', 500], [A.key, 700]])
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': A.key })
    // ponowienie obu plików bez pytania i bez nowych wpisów
    const settled = await dump()
    expect(await importFile(X700())).toMatch(/0 nowych/)
    expect(await dump()).toEqual(settled)
  })

  it('różne kwoty, na odświeżonej karcie wybór „na rachunku z pliku”: obie wpłaty na X, bez przypisania', async () => {
    const c1 = await ask(X500()), c2 = await ask(X700())
    await go(X500(), c1, 'X|1')
    const again = await go(X700(), c2, A.key).catch(x => x)
    expect(await go(X700(), again, 'X|1')).toMatch(/1 nowych/)
    expect(await rows()).toEqual([['X|1', 500], ['X|1', 700]])
    expect(await getMeta('accountAliases', {})).toEqual({})
  })

  it('odwrotna kolejność wyborów (pierwsza: A, druga: osobny X): druga zatrzymana, nic nie zapisuje', async () => {
    const c1 = await ask(X500()), c2 = await ask(X700())
    await go(X500(), c1, A.key)
    const before = await dump()
    await expect(go(X700(), c2, 'X|1')).rejects.toBeInstanceOf(ImportAliasConflict)
    expect(await dump()).toEqual(before)
    expect(await rows()).toEqual([[A.key, 500]])
  })

  it('identyczny plik, pierwsza: osobny X, druga: A – druga pyta ponownie i pokazuje wiersz już zapisany na X; wybór A nie dopisuje go drugi raz bez potwierdzenia', async () => {
    const { ImportNeedsAccount } = await import('../src/importer')
    const c1 = await ask(X500()), c2 = await ask(X500())
    await go(X500(), c1, 'X|1')
    const before = await dump()
    const again = await go(X500(), c2, A.key).catch(x => x)
    expect(again).toBeInstanceOf(ImportNeedsAccount)
    expect(again.unknown[0].appeared.overlap).toMatchObject([{ row: 2, text: '2026-03-01 DEPOSIT 500 PLN' }])
    expect(await dump()).toEqual(before)
    expect(await go(X500(), again, A.key)).toMatch(/0 nowych.*1 pominięto jako zapisane na innym rachunku/)
    expect(await rows()).toEqual([['X|1', 500]])
    // ponowny import: nadal jedna wpłata
    expect(await importFile(X500())).toMatch(/0 nowych/)
    expect(await rows()).toEqual([['X|1', 500]])
  })

  it('identyczny plik, wiersz jawnie oznaczony jako odrębna operacja: zapisany także na A', async () => {
    const c1 = await ask(X500()), c2 = await ask(X500())
    await go(X500(), c1, 'X|1')
    const again = await go(X500(), c2, A.key).catch(x => x)
    expect(await go(X500(), again, A.key, again.unknown[0].appeared.overlap.map((o: any) => o.id))).toMatch(/1 nowych/)
    expect(await rows()).toEqual([[A.key, 500], ['X|1', 500]])
  })

  it('identyczny plik, odwrotna kolejność (pierwsza: A, druga: osobny X): druga zatrzymana, jedna wpłata na A', async () => {
    const c1 = await ask(X500()), c2 = await ask(X500())
    await go(X500(), c1, A.key)
    await expect(go(X500(), c2, 'X|1')).rejects.toBeInstanceOf(ImportAliasConflict)
    expect(await rows()).toEqual([[A.key, 500]])
  })

  it('obie karty wybierają osobny X: zgodne wybory, obie wpłaty na X; identyczny plik – jedna', async () => {
    const c1 = await ask(X500()), c2 = await ask(X700()), c3 = await ask(X500())
    await go(X500(), c1, 'X|1')
    expect(await go(X700(), c2, 'X|1')).toMatch(/1 nowych/)
    expect(await go(X500(), c3, 'X|1')).toMatch(/0 nowych.*1 już było/)
    expect(await rows()).toEqual([['X|1', 500], ['X|1', 700]])
  })

  it('rachunek z pliku powstaje między podziałem wierszy a zapisem: zapis na A przerwany w transakcji, baza bez operacji tego pliku', async () => {
    const c2 = await ask(X700())
    const add = db.tx.bulkAdd.bind(db.tx)
    vi.spyOn(db.tx, 'bulkAdd').mockImplementationOnce((async (r: any) => { await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X 1', wrapper: 'Zwykły' } as any); return add(r) }) as any)
    const err = await go(X700(), c2, A.key).catch(x => x)
    expect(err).toBeInstanceOf(ImportAliasConflict)
    expect(await db.tx.count()).toBe(0)
    expect(await getMeta('accountAliases', {})).toEqual({})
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
