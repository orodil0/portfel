/** Audyt #52: szablon CSV bez strefy jest czytany w czasie polskim na każdym urządzeniu; ponowienie importu nie dubluje i nie przesuwa wpisów. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { importFile } = await import('../src/importer')
const { parseCsv, TEMPLATE_COLS } = await import('../src/core/parsers/csv')
const { bookTx, warsawInstant, yearEdgeOps } = await import('../src/core/bookDay')
const { TaxEngine } = await import('../src/core/tax')
const { FX } = await import('../src/core/fx')

const ZONES = ['Europe/Warsaw', 'Asia/Tokyo', 'America/New_York', 'UTC']
const zone = (tz: string) => { (globalThis as any).process.env.TZ = tz }
const START = (globalThis as any).process.env.TZ
afterAll(() => { if (START === undefined) delete (globalThis as any).process.env.TZ; else zone(START) })

const H = TEMPLATE_COLS.join(';') + '\n'
const ROW = '2026-01-01 00:30:00;D;A;DIVIDEND;AAA;;;PLN;;10;;;\n'
const csv = (text: string, name = 'a.csv') => new File([H + text], name)
const engineYear = (text: string) => {
  const rows = parseCsv(H + text).map(({ broker, number, dateDevice: _d, ...r }, i) => ({ ...r, id: i + 1, account: `${broker}|${number}`, source: 'csv' as const }))
  const accounts = new Map([['D|A', { key: 'D|A', broker: 'D', number: 'A', label: 'D', wrapper: 'Zwykły' as const }]])
  const e = new TaxEngine(bookTx(rows as any), accounts as any, new FX({}, {}, null), new Map(), [])
  return (e as any).cash[0].year as number
}

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('#52: czas polski już przy odczycie pliku', () => {
  it('próba audytora: dywidenda 1 stycznia 2026 00:30 – ta sama chwila i rok 2026 w każdej strefie urządzenia', () => {
    const seen = ZONES.map(tz => { zone(tz); return [parseCsv(H + ROW)[0].date, engineYear(ROW)] })
    expect(seen).toEqual(ZONES.map(() => ['2025-12-31T23:30:00.000Z', 2026]))
  })

  it('brak godziny = południe czasu polskiego; czas letni i zimowy; oba formaty daty', () => {
    for (const tz of ZONES) {
      zone(tz)
      const d = (s: string) => parseCsv(H + `${s};D;A;DEPOSIT;;;;PLN;;10;;;\n`)[0].date
      expect([d('2026-01-15'), d('2026-07-15'), d('15.07.2026 08:05'), d('2026-07-15T08:05:09')], tz)
        .toEqual(['2026-01-15T11:00:00.000Z', '2026-07-15T10:00:00.000Z', '2026-07-15T06:05:00.000Z', '2026-07-15T06:05:09.000Z'])
    }
  })

  it('zmiana czasu: godzina, której w Polsce nie ma, zatrzymuje plik; godzina powtórzona jesienią to pierwsze wystąpienie – w każdej strefie', () => {
    for (const tz of ZONES) {
      zone(tz)
      expect(() => parseCsv(H + '2026-03-29 02:30;D;A;DEPOSIT;;;;PLN;;10;;;\n'), tz).toThrow(/wiersz 2: data nie istnieje \(tej nocy zegary w Polsce przechodzą z 2:00 na 3:00\)/)
      expect(parseCsv(H + '2026-03-29 03:00;D;A;DEPOSIT;;;;PLN;;10;;;\n')[0].date).toBe('2026-03-29T01:00:00.000Z')
      expect(parseCsv(H + '2026-10-25 02:30;D;A;DEPOSIT;;;;PLN;;10;;;\n')[0].date).toBe('2026-10-25T00:30:00.000Z') // czas letni, przed cofnięciem zegarów
      expect(parseCsv(H + '2026-10-25 03:00;D;A;DEPOSIT;;;;PLN;;10;;;\n')[0].date).toBe('2026-10-25T02:00:00.000Z')
      expect(() => parseCsv(H + '2026-02-30;D;A;DEPOSIT;;;;PLN;;10;;;\n')).toThrow(/data nie istnieje/)
      expect(() => parseCsv(H + '2026-01-05 25:00;D;A;DEPOSIT;;;;PLN;;10;;;\n')).toThrow(/data nie istnieje/)
    }
  })

  it('warsawInstant: wynik nie zależy od strefy urządzenia', () => {
    const out = ZONES.map(tz => { zone(tz); return [warsawInstant(2026, 1, 1, 0, 30), warsawInstant(2026, 6, 30, 23, 59, 59), warsawInstant(2026, 3, 29, 2, 0), warsawInstant(2026, 2, 29)] })
    expect(new Set(out.map(x => JSON.stringify(x))).size).toBe(1)
    expect(out[0]).toEqual(['2025-12-31T23:30:00.000Z', '2026-06-30T21:59:59.000Z', null, null])
  })

  it('na urządzeniu w czasie polskim nic się nie zmienia: te same chwile i identyfikatory co przed zmianą', async () => {
    zone('Europe/Warsaw')
    const rows = parseCsv(H + ROW + '2026-07-15 08:05;D;A;DEPOSIT;;;;PLN;;10;;;\n')
    expect(rows.map(r => r.dateDevice)).toEqual([undefined, undefined])
    expect(rows.map(r => r.date)).toEqual([new Date(2026, 0, 1, 0, 30).toISOString(), new Date(2026, 6, 15, 8, 5).toISOString()])
  })
})

describe('#52: ponowienie importu na tym samym i na drugim urządzeniu', () => {
  const FILE = ROW + '2026-03-10 10:15;D;A;BUY;AAA;2;100;PLN;1;;;;\n2026-06-20;D;A;DEPOSIT;;;;PLN;;500;;;\n'
  const picture = async () => (await db.tx.orderBy('id').toArray()).map(t => [t.date, t.type, t.amount, t.extId])

  it('ten sam plik w Warszawie, potem w Tokio i Nowym Jorku: 3 operacje, te same daty i identyfikatory, 0 nowych', async () => {
    zone('Europe/Warsaw')
    expect(await importFile(csv(FILE))).toMatch(/3 nowych/)
    const first = await picture()
    for (const tz of ['Asia/Tokyo', 'America/New_York']) {
      zone(tz)
      expect(await importFile(csv(FILE)), tz).toMatch(/0 nowych.*3 już było/)
      expect(await picture(), tz).toEqual(first)
    }
  })

  it('pierwszy import na dowolnym urządzeniu daje ten sam zapis: daty, identyfikatory i liczba operacji bez różnic między strefami', async () => {
    const out: unknown[] = []
    for (const tz of ZONES) { zone(tz); await db.tx.clear(); await importFile(csv(FILE)); out.push(await picture()) }
    expect(new Set(out.map(x => JSON.stringify(x))).size).toBe(1)
  })

  /** Stan po imporcie sprzed zmiany na urządzeniu w Tokio: chwile liczone w strefie urządzenia, stare identyfikatory. */
  const legacyTokyo = async () => {
    zone('Asia/Tokyo')
    const rows = parseCsv(H + FILE)
    expect(rows.every(r => r.dateDevice)).toBe(true)
    await db.accounts.put({ key: 'D|A', broker: 'D', number: 'A', label: 'D …A', wrapper: 'Zwykły' } as any)
    // odtworzenie starego zapisu: import z datami w strefie urządzenia (reguła sprzed zmiany) – przez podstawienie parsera
    const old = rows.map(({ dateDevice, ...r }) => ({ ...r, date: dateDevice! }))
    const parsers = await import('../src/core/parsers/csv')
    const spy = vi.spyOn(parsers, 'parseCsv').mockReturnValueOnce(old as any)
    expect(await importFile(csv(FILE))).toMatch(/3 nowych/)
    spy.mockRestore()
    // stare wpisy nie mają znacznika reguły czasu polskiego
    await db.tx.toCollection().modify(t => { delete t.clock })
    return picture()
  }

  it('wpisy zaimportowane wcześniej w Tokio (stare chwile i identyfikatory): ponowienie na tym samym urządzeniu nie dubluje i nie przesuwa', async () => {
    const before = await legacyTokyo()
    expect(before[0][0]).toBe('2025-12-31T15:30:00.000Z') // stary zapis: 00:30 czasu tokijskiego
    expect(await importFile(csv(FILE))).toMatch(/0 nowych.*3 już było/)
    expect(await picture()).toEqual(before)
  })

  it('te same wpisy, ten sam plik, ale inne urządzenie (Warszawa): rozpoznane po treści pliku – bez duplikatów i bez przesunięcia', async () => {
    const before = await legacyTokyo()
    zone('Europe/Warsaw')
    expect(await importFile(csv(FILE))).toMatch(/0 nowych.*3 już było/)
    expect(await picture()).toEqual(before)
  })

  it('inny plik z tą samą operacją o innej godzinie: niepewne – nie zapisane drugi raz, konflikt w rejestrze z propozycją; nowe wiersze zapisane', async () => {
    const before = await legacyTokyo()
    zone('Europe/Warsaw')
    const extended = FILE + '2026-09-01 09:00;D;A;DEPOSIT;;;;PLN;;700;;;\n'
    const msg = await importFile(csv(extended, 'rozszerzony.csv'))
    expect(msg).toMatch(/1 nowych transakcji \(z 4\)/)
    expect(msg).toMatch(/3 wstrzymano jako możliwe powtórzenie z inną godziną/)
    const after = await picture()
    expect(after.slice(0, 3)).toEqual(before) // stare wpisy nietknięte
    expect(after.slice(3).map(x => [x[0], x[2]])).toEqual([['2026-09-01T07:00:00.000Z', 700]])
    const issues = await db.issues.toArray()
    expect(issues).toHaveLength(3)
    expect(issues.every(i => /inną godziną .*możliwy wcześniejszy import na urządzeniu w innej strefie/.test(i.reason) && i.proposal?.label === 'Dodaj jako osobną transakcję')).toBe(true)
  })

  for (const tz of ['Europe/Warsaw', 'Asia/Tokyo', 'America/New_York']) it(`audyt po #150 (${tz}): dwie prawdziwe wpłaty 500 zł tego samego dnia o 08:00 i 16:00 – druga nie znika jako „już była”`, async () => {
    zone(tz)
    const R8 = '2026-01-12 08:00;D;A;DEPOSIT;;;;PLN;;500;;;\n', R16 = '2026-01-12 16:00;D;A;DEPOSIT;;;;PLN;;500;;;\n'
    expect(await importFile(csv(R8, 'rano.csv'))).toMatch(/1 nowych/)
    expect(await importFile(csv(R8 + R16, 'caly-dzien.csv'))).toMatch(/1 nowych transakcji \(z 2\).*1 już było/)
    const tx = await db.tx.orderBy('id').toArray()
    expect(tx.map(t => [t.date, t.amount, t.clock])).toEqual([['2026-01-12T07:00:00.000Z', 500, 'pl'], ['2026-01-12T15:00:00.000Z', 500, 'pl']])
    // ponowienie rozszerzonego pliku jest neutralne
    expect(await importFile(csv(R8 + R16, 'caly-dzien.csv'))).toMatch(/0 nowych.*2 już było/)
    expect(await db.tx.count()).toBe(2)
    // w rejestrze tylko zwykła uwaga o wierszu znanym z innego pliku – nic o innej godzinie
    expect((await db.issues.toArray()).map(i => /uznany za tę samą transakcję/.test(i.reason))).toEqual([true])
  })

  it('audyt po #150: osobny plik z samą wpłatą o 16:00 po zapisanej wpłacie o 08:00 (Tokio) – zapisana jako nowa, bez pytania', async () => {
    zone('Asia/Tokyo')
    await importFile(csv('2026-01-12 08:00;D;A;DEPOSIT;;;;PLN;;500;;;\n', 'rano.csv'))
    expect(await importFile(csv('2026-01-12 16:00;D;A;DEPOSIT;;;;PLN;;500;;;\n', 'popoludnie.csv'))).toMatch(/1 nowych/)
    expect(await db.tx.count()).toBe(2)
  })

  it('audyt po #150: starszy wpis rozpoznany dokładnie przez jeden wiersz nie pokrywa drugiego wiersza przez identyfikator ze strefy urządzenia', async () => {
    // stary import w Tokio jednego wiersza 16:00 (zapis 07:00 UTC); nowy plik ma wiersz 08:00 (07:00 UTC w czasie polskim) i 16:00
    zone('Asia/Tokyo')
    const R8 = '2026-01-12 08:00;D;A;DEPOSIT;;;;PLN;;500;;;\n', R16 = '2026-01-12 16:00;D;A;DEPOSIT;;;;PLN;;500;;;\n'
    const rows = parseCsv(H + R16)
    const parsers = await import('../src/core/parsers/csv')
    const spy = vi.spyOn(parsers, 'parseCsv').mockReturnValueOnce(rows.map(({ dateDevice, ...r }) => ({ ...r, date: dateDevice! })) as any)
    await importFile(csv(R16, 'stary.csv'))
    spy.mockRestore()
    await db.tx.toCollection().modify(t => { delete t.clock })
    expect((await db.tx.toArray()).map(t => t.date)).toEqual(['2026-01-12T07:00:00.000Z'])
    // zapisany wpis (07:00 UTC) pasuje dokładnie do wiersza 08:00 czasu polskiego i – starą regułą – do wiersza 16:00: przypisany tylko raz
    const msg = await importFile(csv(R8 + R16, 'nowy.csv'))
    expect(await db.tx.count()).toBe(2)
    expect(msg).toMatch(/1 nowych transakcji \(z 2\)/)
  })

  it('dwie różne operacje o tej samej treści w odstępie doby (codzienna wpłata) nie są mylone z powtórzeniem', async () => {
    zone('Europe/Warsaw')
    await importFile(csv('2026-06-20;D;A;DEPOSIT;;;;PLN;;500;;;\n', 'dzien1.csv'))
    expect(await importFile(csv('2026-06-21;D;A;DEPOSIT;;;;PLN;;500;;;\n', 'dzien2.csv'))).toMatch(/1 nowych/)
    expect(await db.tx.count()).toBe(2)
  })
})

describe('#52: wykaz operacji z przełomu roku', () => {
  const t = (id: number, date: string, source: string) => ({ id, account: 'D|A', date, type: 'DIVIDEND', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 10, source }) as any

  it('31 grudnia i 1 stycznia w czasie polskim ze źródeł z prawdziwą chwilą; XTB i bilans otwarcia poza wykazem; nic nie jest zmieniane', () => {
    const raw = [t(1, '2025-12-31T23:30:00.000Z', 'csv'), // 1 stycznia 00:30 w Polsce, w UTC jeszcze 2025
      t(2, '2025-12-31T15:30:00.000Z', 'csv'), // stary import z Tokio: w Polsce 31 grudnia 16:30
      t(3, '2026-01-01T12:00:00.000Z', 'manual'), t(4, '2026-01-02T09:00:00.000Z', 'mbank'), t(5, '2025-12-30T22:59:00.000Z', 'csv'),
      t(6, '2026-01-01T00:30:00.000Z', 'xtb'), t(7, '2025-12-31T23:59:59.000Z', 'opening')]
    const copy = JSON.stringify(raw)
    const out = yearEdgeOps(bookTx(raw))
    expect(out.map(o => [o.tx.id, o.year, o.crossing, o.instant])).toEqual([
      [3, 2026, false, '2026-01-01T12:00:00.000Z'], [1, 2026, true, '2025-12-31T23:30:00.000Z'], [2, 2025, false, '2025-12-31T15:30:00.000Z']])
    expect(JSON.stringify(raw)).toBe(copy)
  })
})
