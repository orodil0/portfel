import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectPkoOrders, parsePkoOrders } from '../src/brokers/pko/orders'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
const { db, exportAll } = await import('../src/db')
const { importFile, describeFile, ImportNeedsAccount } = await import('../src/importer')
const run = importFile

// Dane fikcyjne w układzie eksportu PKO „Historia zleceń” (UTF-8 z BOM, CRLF).
const HEAD = 'Id zlecenia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Ilość wykonana;Typ zlecenia;Limit ceny;Waluta Limit ceny;Stan;Ważność'
const SAMPLE = '\uFEFF' + [HEAD,
  '9000005;AAA;WWA;PLN;Sprzedaż;10;0;LIMIT;60,00;PLN;Unieważnione;05.09.2025',
  '9000004;BBB;WWA;PLN;Sprzedaż;30;30;LIMIT;172,00;PLN;Zrealizowane;25.07.2025',
  '9000003;AAA;WWA;PLN;Kupno;40;40;LIMIT;1 234,50;PLN;Zrealizowane;04.03.2025',
  '9000002;BBB;WWA;PLN;Kupno;246;15;LIMIT;105,00;PLN;Anulowane;05.02.2025',
  '9000001;BBB;WWA;PLN;Kupno;15;15;LIMIT;133,00;PLN;Zrealizowane;07.02.2025', ''].join('\r\n')
const file = (text: string, name = 'Raport_historia_zlecen.csv') => ({ name, size: text.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as unknown as File
const TABLES = ['tx', 'raw', 'accounts', 'snapshots', 'prices', 'issues', 'valuations', 'meta'] as const
beforeEach(async () => { await Promise.all(TABLES.map(t => (db as any)[t].clear())) })
const snap = (account: string, positions: [string, number][]) => db.snapshots.put({ account, broker: 'PKO', number: account.slice(4), asOf: '2026-12-15T12:00:00.000Z',
  positions: positions.map(([symbol, quantity]) => ({ symbol, quantity, value: quantity * 10, valueCurrency: 'PLN', cost: null })) } as any)

describe('PKO – historia zleceń: parser', () => {
  it('rozpoznaje plik po nagłówku (z BOM)', () => {
    expect(detectPkoOrders(SAMPLE)).toBe(true)
    expect(detectPkoOrders('data;broker;rachunek;typ\n')).toBe(false)
  })
  it('bierze tylko wykonaną część zleceń: cena = limit, dzień = ważność, bez prowizji', () => {
    const f = parsePkoOrders(SAMPLE)
    expect(f.skipped).toBe(1); expect(f.partial).toBe(1); expect(f.problems).toEqual([])
    expect(f.tx.map(t => [t.extId, t.type, t.symbol, t.quantity, t.price, t.date.slice(0, 10), t.fee])).toEqual([
      ['pkozl:9000004', 'SELL', 'BBB', 30, 172, '2025-07-25', 0],
      ['pkozl:9000003', 'BUY', 'AAA', 40, 1234.5, '2025-03-04', 0],
      ['pkozl:9000002', 'BUY', 'BBB', 15, 105, '2025-02-05', 0],
      ['pkozl:9000001', 'BUY', 'BBB', 15, 133, '2025-02-07', 0]])
    expect(f.net).toEqual({ BBB: 0, AAA: 40 })
    expect(f.tx[2].note).toContain('wykonano 15 z 246')
    expect([f.from, f.to]).toEqual(['2025-02-05', '2025-07-25'])
  })
  it('wykonane zlecenie bez limitu ceny nie jest zgadywane – trafia do problemów', () => {
    const f = parsePkoOrders([HEAD, '9000009;AAA;WWA;PLN;Kupno;5;5;PKC;;PLN;Zrealizowane;04.03.2025'].join('\n'))
    expect(f.tx).toEqual([]); expect(f.problems).toHaveLength(1); expect(f.problems[0].reason).toContain('bez limitu ceny')
  })
  it('#230: błąd wiersza niesie datę z kolumny „Ważność”, gdy da się ją odczytać; inaczej zostaje bez daty', () => {
    const f = parsePkoOrders([HEAD, '9000009;AAA;WWA;PLN;Kupno;5;5;PKC;;PLN;Zrealizowane;04.03.2025', '9000010;AAA;WWA;PLN;Kupno;x;5;LIMIT;10;PLN;Zrealizowane;05.03.2025',
      '9000011;AAA;WWA;PLN;Kupno;5;5;LIMIT;10;PLN;Zrealizowane;wkrótce', '9000012;AAA;WWA;PLN;Kupno;5;5'].join('\n'))
    expect(f.problems.map(p => p.date)).toEqual(['2025-03-04', '2025-03-05', undefined, undefined])
  })
})

describe('PKO – historia zleceń: import', () => {
  it('lista plików nazywa format', async () => {
    expect((await describeFile(file(SAMPLE))).label).toContain('PKO – historia zleceń')
  })
  it('bez rachunków PKO w aplikacji pyta, zamiast po cichu tworzyć rachunek; nowy rachunek powstaje po jawnym wyborze, ponowny import nic nie dubluje', async () => {
    const e: any = await importFile(file(SAMPLE)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect([e.unknown[0].noNumber, e.unknown[0].noTarget, e.manual]).toEqual([true, true, []])
    expect([await db.accounts.count(), await db.tx.count()]).toEqual([0, 0])
    expect(await importFile(file(SAMPLE), { accounts: { [e.unknown[0].key]: e.unknown[0].key } })).toContain('4 nowych operacji')
    const acc = (await db.accounts.toArray()).map(a => a.key)
    expect(acc).toHaveLength(1); expect(acc[0]).toMatch(/^PKO\|zlecenia-/)
    // te same zlecenia są już w aplikacji: bez pytania, na ten sam rachunek
    expect(await importFile(file(SAMPLE))).toContain('0 nowych operacji')
    expect(await db.tx.count()).toBe(4)
  })
  it('gdy są rachunki PKO, pyta o rachunek i podpowiada ten, którego stan pasuje do zleceń; nic nie zapisuje przed decyzją', async () => {
    await db.accounts.bulkPut([{ key: 'PKO|111', broker: 'PKO', number: '111', label: 'PKO …111', wrapper: 'Zwykły' }, { key: 'PKO|222', broker: 'PKO', number: '222', label: 'PKO …222', wrapper: 'Zwykły' }] as any)
    await snap('PKO|111', [['AAA', 40], ['EDO0134', 10]]); await snap('PKO|222', [['AAA', 7]])
    const e: any = await importFile(file(SAMPLE)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown[0].noNumber).toBe(true); expect(e.unknown[0].suggest).toBe('PKO|111')
    expect(e.manual.map((m: any) => m.key)).toEqual(['PKO|111', 'PKO|222'])
    expect(await db.tx.count()).toBe(0)
    const msg = await importFile(file(SAMPLE), { accounts: { [e.unknown[0].key]: 'PKO|111' } })
    expect(msg).toContain('PKO …111'); expect(msg).toContain('cena = limit')
    expect((await db.tx.toArray()).every(t => t.account === 'PKO|111' && t.source === 'csv')).toBe(true)
    // nowszy eksport z tymi samymi zleceniami trafia na ten sam rachunek bez pytania i dopisuje tylko nowe
    const more = SAMPLE + '9000006;AAA;WWA;PLN;Sprzedaż;5;5;LIMIT;1 300,00;PLN;Zrealizowane;01.10.2025\r\n'
    expect(await importFile(file(more))).toContain('1 nowych operacji (z 5)')
    expect(await db.tx.where('account').equals('PKO|111').count()).toBe(5)
  })
  it('#230: błąd wiersza zamyka się sam, gdy poprawiony plik obejmuje jego datę; plik z innego okresu go nie zamyka', async () => {
    await db.accounts.put({ key: 'PKO|111', broker: 'PKO', number: '111', label: 'PKO …111', wrapper: 'Zwykły' } as any)
    const importFile = async (f: File) => { const e: any = await run(f).catch(x => x); return e instanceof ImportNeedsAccount ? run(f, { accounts: { [e.unknown[0].key]: 'PKO|111' } }) : typeof e === 'string' ? e : Promise.reject(e) }
    const BAD = '9000009;AAA;WWA;PLN;Kupno;5;5;PKC;;PLN;Zrealizowane;04.03.2025\r\n'
    await importFile(file(SAMPLE + BAD))
    const [open] = await db.issues.toArray()
    expect([open.status, open.level, open.date]).toEqual(['open', 'error', '2025-03-04'])
    // ten sam eksport pod tą samą nazwą, ale tylko ze zleceniem z października: nie obejmuje 4 marca
    await importFile(file('\uFEFF' + HEAD + '\r\n9000001;BBB;WWA;PLN;Kupno;15;15;LIMIT;133,00;PLN;Zrealizowane;07.02.2025\r\n'))
    await importFile(file('\uFEFF' + HEAD + '\r\n9000004;BBB;WWA;PLN;Sprzedaż;30;30;LIMIT;172,00;PLN;Zrealizowane;25.07.2025\r\n'))
    expect((await db.issues.toArray()).map(i => i.status)).toEqual(['open'])
    // poprawiony pełny plik (zlecenie dostało limit): obejmuje 4 marca i już nie zgłasza błędu
    await importFile(file(SAMPLE + BAD.replace('PKC;;', 'LIMIT;50,00;')))
    const [done] = await db.issues.toArray()
    expect(done.status).toBe('fixed')
    expect(done.history!.at(-1)!.why).toBe('poprawione: ponowny import nie zgłasza problemu')
  })
  it('stan niepasujący do żadnego rachunku: pytanie bez podpowiedzi', async () => {
    await db.accounts.put({ key: 'PKO|222', broker: 'PKO', number: '222', label: 'PKO …222', wrapper: 'Zwykły' } as any)
    await snap('PKO|222', [['AAA', 7]])
    const e: any = await importFile(file(SAMPLE)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount); expect(e.unknown[0].suggest).toBeUndefined()
  })
})

// #72 (3/4 audytora): historia zleceń bez numeru rachunku też uzupełnia rachunek bilansem – razem z operacjami albo wcale
describe('PKO – historia zleceń: bilans otwarcia w tej samej transakcji co operacje (#72)', () => {
  const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }
  const KEY = /^PKO\|zlecenia-/
  const prepare = async () => {
    await db.accounts.put({ key: 'PKO|111', broker: 'PKO', number: '111', label: 'PKO …111', wrapper: 'Zwykły' } as any)
    await db.snapshots.put({ account: 'PKO|111', broker: 'PKO', number: '111', asOf: '2026-12-15T12:00:00.000Z', cash: 1000,
      positions: [{ symbol: 'AAA', quantity: 40, value: 400, valueCurrency: 'PLN', cost: null }, { symbol: 'EDO0134', quantity: 10, value: 1000, valueCurrency: 'PLN', cost: null }] } as any)
    const e: any = await importFile(file(SAMPLE)).catch(x => x)
    expect(e.unknown[0].key).toMatch(KEY)
    return { [e.unknown[0].key]: 'PKO|111' }
  }
  afterEach(() => { vi.restoreAllMocks() })

  for (const [name, arm] of [
    ['zapis bilansu', () => { const add = db.tx.add.bind(db.tx); vi.spyOn(db.tx, 'add').mockImplementation(((t: any, ...r: any[]) => t?.source === 'opening' ? Promise.reject(new Error('awaria bilansu')) : add(t, ...r)) as any) }],
    ['zapis operacji', () => { vi.spyOn(db.tx, 'bulkAdd').mockImplementation((() => Promise.reject(new Error('awaria operacji'))) as any) }],
  ] as [string, () => void][]) it(`awaria: ${name} – baza jak przed próbą; ponowienie zapisuje operacje i bilans bez duplikatów`, async () => {
    const accounts = await prepare()
    const start = await dump()
    arm()
    await expect(importFile(file(SAMPLE), { accounts, opening: ['PKO|111'] })).rejects.toThrow(/awaria/)
    vi.restoreAllMocks()
    expect(await dump()).toEqual(start)
    const msg = await importFile(file(SAMPLE), { accounts, opening: ['PKO|111'] })
    expect(msg).toContain('4 nowych operacji'); expect(msg).toContain('uzupełniono bilansem otwarcia z raportu')
    const tx = await db.tx.toArray()
    expect(tx.filter(t => t.source === 'csv')).toHaveLength(4)
    // bilans: obligacje spoza pliku i gotówka; AAA (40 szt.) jest w pliku, więc nie wchodzi do bilansu drugi raz
    expect(tx.filter(t => t.source === 'opening').map(t => t.symbol ?? 'gotówka').sort()).toEqual(['EDO0134', 'gotówka'])
    const done = await dump()
    expect(await importFile(file(SAMPLE), { opening: ['PKO|111'] })).toContain('0 nowych operacji')
    expect((await dump()).tx).toEqual(done.tx)
  })

  it('świadomy import bez bilansu zapisuje same operacje', async () => {
    const accounts = await prepare()
    expect(await importFile(file(SAMPLE), { accounts })).not.toContain('bilansem')
    expect((await db.tx.toArray()).map(t => t.source)).toEqual(['csv', 'csv', 'csv', 'csv'])
  })
})

