// Druga grupa przeglądu #74 (spójność zapisu): #51, #52, #53, #72, #73, #10. Dane fikcyjne.
;(globalThis as any).process.env.TZ = 'Europe/Warsaw'
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sheet } from '../src/core/parsers/xtb'
import { cash, open, sheets } from './fixtures/xtbSample'
import { TRANS } from './mbankCsv.test'
import { fromLocalInput, toLocalInput, txProblems } from '../src/core/validate'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: { sheets: Sheet[] }) => f.sheets ?? [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, exportAll, importAll } = await import('../src/db')
const { importFile } = await import('../src/importer')
const csv = (text: string, name = 'a.csv') => new File([text], name)
const xlsx = (s: Sheet[], name = 'PLN_11111111.xlsx') => ({ name, size: 1, lastModified: 0, sheets: s }) as unknown as File
const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const DEP = '2026-01-02;D;a;DEPOSIT;;;;PLN;;500\n'
const dump = async () => ({ ...(await exportAll()), exportedAt: '' })

beforeEach(async () => { vi.restoreAllMocks(); await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()]) })

describe('#51: wadliwa operacja nie trafia do bazy', () => {
  const bad: [string, string, RegExp][] = [
    ['zakup bez ilości', '2026-01-05;D;a;BUY;AAA.PL;;20;PLN;0;\n', /wiersz 3: kupno\/sprzedaż bez ilości/],
    ['zakup bez symbolu', '2026-01-05;D;a;BUY;;5;20;PLN;0;\n', /wiersz 3: kupno\/sprzedaż bez papieru/],
    ['zakup bez ceny', '2026-01-05;D;a;BUY;AAA.PL;5;;PLN;0;\n', /wiersz 3: kupno\/sprzedaż bez ceny/],
    ['uszkodzona liczba', '2026-01-05;D;a;BUY;AAA.PL;5szt;20;PLN;0;\n', /wiersz 3: pole „ilosc” nie jest liczbą/],
    ['nieistniejąca data', '2026-02-30;D;a;BUY;AAA.PL;5;20;PLN;0;\n', /wiersz 3: data nie istnieje/],
    ['wpłata bez kwoty', '2026-01-05;D;a;DEPOSIT;;;;PLN;;\n', /wiersz 3: brak kwoty/],
  ]
  for (const [name, row, re] of bad) it(name + ' zatrzymuje cały plik', async () => {
    await expect(importFile(csv(H + DEP + row))).rejects.toThrow(re)
    expect(await db.tx.count()).toBe(0)
    expect(await db.accounts.count()).toBe(0)
  })
  it('jawna cena 0 (przydział) jest dozwolona, a eksport → odtworzenie w czystej bazie daje to samo', async () => {
    await importFile(csv(H + DEP + '2026-01-05;D;a;BUY;AAA.PL;5;0;PLN;0;\n'))
    const copy = JSON.parse(JSON.stringify(await exportAll()))
    await Promise.all([db.tx.clear(), db.accounts.clear()])
    await importAll(copy)
    expect({ ...(await dump()), exportedAt: '' }).toEqual({ ...copy, exportedAt: '' })
    expect(await db.tx.count()).toBe(2)
  })
  it('ten sam walidator w formularzu i kopii', () => {
    expect(txProblems({ date: '2026-01-05T10:00:00.000Z', type: 'BUY', symbol: ' ', quantity: 0, price: 1, currency: 'PLN' })).toEqual(['kupno/sprzedaż bez papieru', 'kupno/sprzedaż bez ilości'])
    expect(txProblems({ date: '2026-01-05T10:00:00.000Z', type: 'BUY', symbol: 'A', quantity: 1, price: 0, currency: 'PLN' })).toEqual([])
  })
})

describe('#52: zapis bez zmian nie przesuwa czasu operacji (Europe/Warsaw)', () => {
  it('przełom roku: dwa zapisy bez zmiany zostawiają znacznik co do milisekundy', () => {
    const iso = '2026-01-01T00:30:45.000Z'
    const shown = toLocalInput(iso)
    expect(shown).toBe('2026-01-01T01:30')
    const once = fromLocalInput(shown, iso)
    expect(once).toBe(iso)
    expect(fromLocalInput(toLocalInput(once), once)).toBe(iso)
  })
  it('zmiana czasu przelicza ze strefy formularza: zima +1, lato +2', () => {
    expect(fromLocalInput('2026-01-01T02:00', '2026-01-01T00:30:45.000Z')).toBe('2026-01-01T01:00:00.000Z')
    expect(toLocalInput('2026-07-01T10:00:00.000Z')).toBe('2026-07-01T12:00')
    expect(fromLocalInput('2026-07-01T13:15', '2026-07-01T10:00:00.000Z')).toBe('2026-07-01T11:15:00.000Z')
  })
  it('nowy wpis i błędna data', () => {
    expect(fromLocalInput('2026-03-10T10:15')).toBe('2026-03-10T09:15:00.000Z')
    expect(() => fromLocalInput('')).toThrow(/poprawną datę/)
  })
})

describe('#72: przerwany import CSV nie zostawia części pliku', () => {
  const two = H + '2026-03-10;D;a;BUY;ABC;10;20;PLN;0;\n' + '2026-03-11;D;a;BUY;XYZ;5;30;PLN;0;\n'
  it('błąd zapisu operacji: baza jak przed importem, ponowna próba daje dokładnie dwa zakupy', async () => {
    const before = await dump()
    vi.spyOn(db.tx, 'bulkAdd').mockRejectedValueOnce(new Error('awaria zapisu'))
    await expect(importFile(csv(two))).rejects.toThrow(/awaria zapisu/)
    expect(await dump()).toEqual(before)
    expect(await importFile(csv(two))).toMatch(/2 nowych/)
    expect(await db.tx.count()).toBe(2)
  })
  it('błąd przy tworzeniu ostrzeżeń wycofuje też operacje i rachunek', async () => {
    await importFile(csv(two, 'styczen.csv'))
    const before = await dump()
    vi.spyOn(db.issues, 'add').mockRejectedValueOnce(new Error('awaria rejestru'))
    await expect(importFile(csv(two + '2026-03-12;D;nowy;BUY;QQQ;1;1;PLN;0;\n', 'luty.csv'))).rejects.toThrow(/awaria rejestru/)
    expect(await dump()).toEqual(before)
  })
})

describe('#73: rachunek w archiwum nie przyjmuje nowych operacji z pliku', () => {
  const buy = H + '2026-03-10;D;a;BUY;ABC;10;20;PLN;0;\n'
  it('nowa operacja: plik zatrzymany, nic nie zapisano; po przywróceniu rachunku wchodzi', async () => {
    await db.accounts.put({ key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły', archived: '2026-01-01' } as any)
    await expect(importFile(csv(buy + '2026-03-11;D;b;BUY;XYZ;1;1;PLN;0;\n'))).rejects.toThrow(/w archiwum od 2026-01-01.*Nic nie zapisano/)
    expect(await db.tx.count()).toBe(0)
    expect(await db.accounts.count()).toBe(1)
    await db.accounts.update('D|a', { archived: undefined })
    expect(await importFile(csv(buy))).toMatch(/1 nowych/)
  })
  it('ponowny import tego, co już jest na zarchiwizowanym rachunku, nie jest błędem', async () => {
    await importFile(csv(buy))
    await db.accounts.update('D|a', { archived: '2026-06-01' })
    expect(await importFile(csv(buy))).toMatch(/0 nowych.*1 już było/)
  })
})

describe('#53: XTB bez arkusza pozycji nie zamyka różnic i nie zapisuje pustego stanu', () => {
  const open14 = open.map(r => r[2] === 'AAA.PL' && r[3] === 'STOCK' ? [...r.slice(0, 5), 14, r[6]] : r)
  const full = (o: unknown[][]): Sheet[] => [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: cash }, { sheet: 'Open Positions', data: o }]
  const cashOnly: Sheet[] = [{ sheet: 'Cash Operations', data: [cash[0], ['Data as of report generated', new Date('2026-12-16T16:00:00Z')], ...cash.slice(2)] }]
  const aaa = async () => (await db.issues.toArray()).find(i => i.level === 'mismatch' && i.symbol === 'AAA.PL')
  it('brak kontroli zostawia różnicę otwartą i poprzedni raport jako ostatni znany', async () => {
    await importFile(xlsx(full(open14)))
    expect((await aaa())?.status).toBe('open')
    expect(await importFile(xlsx(cashOnly))).toMatch(/liczby papierów nie sprawdzono/)
    expect((await aaa())?.status).toBe('open')
    const snap = await db.snapshots.get('XTB|11111111')
    expect(snap!.positions.length).toBe(1)
    expect(snap!.asOf.slice(0, 10)).toBe('2026-12-15')
  })
  it('pełny zgodny raport zamyka różnicę raz, z historią; ponowne wykrycie otwiera ją znowu', async () => {
    await importFile(xlsx(full(open14)))
    await importFile(xlsx(sheets))
    expect((await aaa())?.history?.map(h => h.status)).toEqual(['open', 'fixed'])
    await importFile(xlsx(sheets))
    expect((await aaa())?.history?.map(h => h.status)).toEqual(['open', 'fixed'])
    await importFile(xlsx(full(open14)))
    expect((await aaa())?.status).toBe('open')
    expect((await aaa())?.history?.map(h => h.status)).toEqual(['open', 'fixed', 'open'])
  })
})

describe('#10: mBank – kontrola na chwilę raportu', () => {
  const snap = (asOf: string) => ({ account: 'mBank|11112222', broker: 'mBank', number: '11112222', asOf, cash: 0,
    positions: [{ symbol: 'ALFA', name: 'ALFA', quantity: 7, price: 60, currency: 'PLN', value: 420, valueCurrency: 'PLN', cost: null },
      { symbol: 'ETFX', name: 'ETFX', quantity: 10, price: 20, currency: 'EUR', value: 200, valueCurrency: 'EUR', cost: null }] })
  const alfa = async () => (await db.issues.toArray()).find(i => i.level === 'mismatch' && i.symbol === 'ALFA')
  // historia: 6 szt. przed raportem; wariant z zakupem 1 szt. PO raporcie
  const later = TRANS.replace('10.07.2024 11:00:00;ALFA', '20.08.2024 11:00:00;ALFA;WWA-GPW;K;1;60,00;PLN;3,00;PLN;60,00;PLN\n10.07.2024 11:00:00;ALFA')
  it('zakup późniejszy niż raport nie zamyka różnicy 6 z 7', async () => {
    await db.snapshots.put(snap('2024-08-01T10:00:00.000Z'))
    await importFile(csv(TRANS, 't.csv'))
    expect((await alfa())?.status).toBe('open')
    expect(await importFile(csv(later, 't2.csv'))).toMatch(/1 różnic z raportem/)
    expect((await alfa())?.status).toBe('open')
    expect((await alfa())?.raw).toBe('ALFA: z historii 6, w raporcie 7')
  })
  it('zakup przed raportem faktycznie uzgadnia i zamyka z historią statusów', async () => {
    await db.snapshots.put(snap('2024-09-01T10:00:00.000Z'))
    await importFile(csv(TRANS, 't.csv'))
    expect((await alfa())?.status).toBe('open')
    expect(await importFile(csv(later, 't2.csv'))).toMatch(/zgodne z raportem/)
    expect((await alfa())?.history?.map(h => h.status)).toEqual(['open', 'fixed'])
  })
})
