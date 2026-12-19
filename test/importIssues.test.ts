import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIN, TRANS } from './mbankCsv.test'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { importFile } = await import('../src/importer')
const csv = (text: string, name = 'a.csv') => new File([text], name)
const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n'
const BUY = '2026-03-10;mBank;123;BUY;ABC;10;20;PLN;0;;;;\n'
const qty = async () => (await db.tx.toArray()).filter(t => t.symbol === 'ABC').reduce((s, t) => s + t.quantity, 0)

beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear()]) })

describe('#2 A: import CSV – identyczne wiersze', () => {
  it('dwa identyczne zakupy w pliku = 20 szt.; ponowny import = 0 nowych, 20 szt.', async () => {
    expect(await importFile(csv(H + BUY + BUY))).toMatch(/2 nowych/)
    expect(await qty()).toBe(20)
    expect(await importFile(csv(H + BUY + BUY))).toMatch(/0 nowych.*2 już było/)
    expect(await qty()).toBe(20)
  })
  it('inna waluta lub prowizja to inna transakcja', async () => {
    await importFile(csv(H + BUY + BUY.replace(';0;;;;', ';1;;;;') + BUY.replace(';PLN;', ';EUR;')))
    expect(await db.tx.count()).toBe(3)
  })
  it('nakładający się eksport (inny plik, ten sam wiersz) – pominięty, ale z ostrzeżeniem i propozycją', async () => {
    await importFile(csv(H + BUY, 'styczen.csv'))
    expect(await importFile(csv(H + BUY, 'luty.csv'))).toMatch(/do sprawdzenia/)
    const [i] = await db.issues.toArray()
    expect(i.reason).toMatch(/styczen\.csv/)
    expect(i.proposal?.quantity).toBe(10)
    expect(await qty()).toBe(10)
  })
  it('weryfikacja #2: dwa powtórzone wiersze z innego pliku = dwie osobne decyzje, bez powielania przy kolejnym imporcie', async () => {
    await importFile(csv(H + BUY + BUY, 'a.csv'))
    expect(await importFile(csv(H + BUY + BUY + '2026-03-11;mBank;123;BUY;XYZ;1;5;PLN;0;;;;\n', 'b.csv'))).toMatch(/1 nowych.*2 już było.*2 do sprawdzenia/)
    const issues = await db.issues.toArray()
    expect(issues.length).toBe(2)
    expect(issues.map(i => i.proposal?.quantity)).toEqual([10, 10])
    await db.issues.update(issues[0].id!, { status: 'ignored' })
    await importFile(csv(H + BUY + BUY + '2026-03-11;mBank;123;BUY;XYZ;1;5;PLN;0;;;;\n', 'b.csv'))
    expect((await db.issues.toArray()).map(i => i.status).sort()).toEqual(['ignored', 'open'])
    expect(await qty()).toBe(20)
  })
  it('weryfikacja #2: ta sama nazwa pliku, inna treść – wspólny wiersz dostaje ostrzeżenie; identyczny plik nie', async () => {
    await importFile(csv(H + BUY, 'eksport.csv'))
    expect(await importFile(csv(H + BUY, 'eksport.csv'))).not.toMatch(/do sprawdzenia/)
    expect(await importFile(csv(H + BUY + '2026-03-11;mBank;123;BUY;XYZ;1;5;PLN;0;;;;\n', 'eksport.csv'))).toMatch(/1 nowych.*1 do sprawdzenia/)
    expect((await db.issues.toArray())[0].reason).toMatch(/innym pliku o tej samej nazwie/)
  })
  it('migracja: wpis ze starym identyfikatorem przejęty, ręczna poprawka zostaje', async () => {
    const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) }
    await db.accounts.put({ key: 'mBank|123', broker: 'mBank', number: '123', label: 'm', wrapper: 'Zwykły' })
    await importFile(csv(H + BUY)) // wpis z datą w formacie parsera
    const t = (await db.tx.toArray())[0]
    await db.tx.clear()
    await db.tx.add({ ...t, id: undefined, extId: 'csv:' + hash(['mBank|123', t.date, 'BUY', 'ABC', 10, 20, 0].join('|')), note: 'moja notatka' })
    expect(await importFile(csv(H + BUY + BUY))).toMatch(/1 nowych.*1 już było/)
    expect(await qty()).toBe(20)
    expect((await db.tx.toArray()).find(x => x.note === 'moja notatka')?.extId).toMatch(/^csv2:/)
  })
})

describe('#10 B: brak kontroli to nie zgodność', () => {
  const snap = { account: 'mBank|11112222', broker: 'mBank', number: '11112222', asOf: '2024-12-30T12:00:00.000Z', cash: 0,
    positions: [{ symbol: 'ALFA', name: 'ALFA', quantity: 7, price: 60, currency: 'PLN', value: 420, valueCurrency: 'PLN', cost: null },
      { symbol: 'ETFX', name: 'ETFX', quantity: 10, price: 20, currency: 'EUR', value: 200, valueCurrency: 'EUR', cost: null }] }
  const open = async () => (await db.issues.toArray()).filter(i => i.level === 'mismatch' && i.status === 'open')
  it('różnica z historii transakcji zostaje po imporcie historii finansowej (oba porządki)', async () => {
    await db.snapshots.put(snap)
    await importFile(csv(TRANS, 't.csv'))
    expect((await open()).map(i => i.symbol)).toContain('ALFA')
    expect(await importFile(csv(FIN, 'f.csv'))).toMatch(/historia finansowa/)
    expect((await open()).map(i => i.symbol)).toContain('ALFA')
    await importFile(csv(TRANS, 't.csv')) // ponowny import
    expect((await open()).map(i => i.symbol)).toContain('ALFA')
  })
  it('różnica znika dopiero po faktycznym uzgodnieniu, z historią statusów', async () => {
    await db.snapshots.put(snap)
    await importFile(csv(TRANS, 't.csv'))
    await db.snapshots.put({ ...snap, positions: snap.positions.map(p => p.symbol === 'ALFA' ? { ...p, quantity: 6 } : p) })
    await importFile(csv(TRANS, 't.csv'))
    const alfa = (await db.issues.toArray()).find(i => i.symbol === 'ALFA')!
    expect(alfa.status).toBe('fixed')
    expect(alfa.history?.map(h => h.status)).toEqual(['open', 'fixed'])
  })
})

describe('A01: CSV z wypłatami bez znaku', () => {
  it('po imporcie wypłaty są ujemne, a rejestr ma tyle ostrzeżeń, ile zmienionych wierszy', async () => {
    await Promise.all([db.tx.clear(), db.issues.clear(), db.accounts.clear()])
    const W = (d: string, a: string) => `${d};Dom;Z1;WYPLATA;;;;PLN;;${a};;;\n`
    const out = await importFile(csv(H + `2026-01-02;Dom;Z1;WPLATA;;;;PLN;;10000;;;\n` + W('2026-02-02', '4000') + W('2026-02-03', '250,50') + W('2026-02-04', '-100'), 'znak.csv'))
    expect(out).toMatch(/4 nowych/)
    const rows = await db.tx.where('type').equals('WITHDRAWAL').toArray()
    expect(rows.map(r => r.amount).sort((a, b) => a - b)).toEqual([-4000, -250.5, -100])
    expect(rows.every(r => !('signFixed' in r))).toBe(true)
    const issues = (await db.issues.toArray()).filter(i => /zmieniono znak/.test(i.reason))
    expect(issues.length).toBe(2)
    expect(issues.every(i => i.level === 'warning' && !!i.extId)).toBe(true)
    // ponowny import tego samego pliku niczego nie dubluje
    expect(await importFile(csv(H + `2026-01-02;Dom;Z1;WPLATA;;;;PLN;;10000;;;\n` + W('2026-02-02', '4000') + W('2026-02-03', '250,50') + W('2026-02-04', '-100'), 'znak.csv'))).toMatch(/0 nowych.*4 już było/)
    expect((await db.issues.toArray()).filter(i => /zmieniono znak/.test(i.reason)).length).toBe(2)
  })
})
