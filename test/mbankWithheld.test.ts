/**
 * P4-1: dywidenda zagraniczna w historii finansowej mBanku z podatkiem pobranym u źródła („stawka podatku: 15%”).
 * Dane fikcyjne; część z prawdziwym zapisem w bazie (ponowny import pliku wczytanego przed zmianą).
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { parseMbankCsv, withheld } = await import('../src/brokers/mbank/csv')
const { TaxEngine } = await import('../src/core/tax')
const { FX } = await import('../src/core/fx')

const head = 'mBank S.A.\n\neMAKLER - Historia finansowa\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\nData;Opis;Kwota\n'
const row = (rate: string, amount: string, label = 'stawka podatku') => `20.12.2024 15:00:00;Dywidenda z 10 PW: US0000000001 DP: 2024-12-10 stawka brutto w wal.: 0.5 ${label}: ${rate} kurs przewalutowania: 4.3 |DV1;${amount}\n`
const sum = (f: ReturnType<typeof parseMbankCsv>, type: string) => +f.tx.filter(t => t.type === type).reduce((s, t) => s + t.amount, 0).toFixed(2)

describe('P4-1: odczyt wiersza', () => {
  it('stawka 15%, wpływ 18,28 = 21,50 − 15%: dywidenda brutto 21,50 i podatek u źródła 3,22; suma operacji = kwota wpływu', () => {
    const f = parseMbankCsv(head + row('15%', '18,28'))
    expect([sum(f, 'DIVIDEND'), sum(f, 'WHT'), f.cashDelta, f.unknown]).toEqual([21.5, -3.22, 18.28, []])
    expect(+f.tx.reduce((s, t) => s + t.amount, 0).toFixed(2)).toBe(18.28)
    // wiersz dywidendy bez zmian (kwota wpływu i klucz), dwa nowe wpisy mają klucze pochodne
    const [d, up, w] = f.tx
    expect([d.type, d.amount, up.type, up.amount, w.type, w.amount]).toEqual(['DIVIDEND', 18.28, 'DIVIDEND', 3.22, 'WHT', -3.22])
    expect([up.extId, w.extId]).toEqual([`${d.extId}:brutto`, `${d.extId}:wht`])
    expect(new Set([d.date, up.date, w.date]).size).toBe(1)
    expect(new Set([d.symbol, up.symbol, w.symbol])).toEqual(new Set(['US0000000001']))
  })
  it('zapis z 2026 r. „stawka pod.: 15%” działa tak samo', () => {
    const f = parseMbankCsv(head + row('15%', '18,28', 'stawka pod.'))
    expect([sum(f, 'DIVIDEND'), sum(f, 'WHT')]).toEqual([21.5, -3.22])
  })
  it('stawka 0%: jeden wpis jak dotąd, ten sam klucz co przed zmianą', () => {
    const f = parseMbankCsv(head + row('0%', '21,50'))
    expect(f.tx.map(t => [t.type, t.amount])).toEqual([['DIVIDEND', 21.5]])
    expect(f.tx[0].extId).toBe(parseMbankCsv(head + row('15%', '18,28')).tx[0].extId!.replace('15%', '0%').replace('18,28', '21,50'))
    expect(f.unknown).toEqual([])
  })
  it('wpływ niezgodny z brutto minus podatek (np. kwota brutto albo inna stawka): bez podatku u źródła, ostrzeżenie do sprawdzenia, import nie staje', () => {
    const f = parseMbankCsv(head + row('15%', '21,50'))
    expect(f.tx.map(t => [t.type, t.amount])).toEqual([['DIVIDEND', 21.5]])
    expect(f.unknown.map(p => [p.level, p.amount])).toEqual([['warning', 21.5]])
    expect(f.unknown[0].reason).toContain('oczekiwano 18,28 zł')
  })
  it('withheld: tolerancja jednego grosza, brak danych = null', () => {
    expect(withheld('Dywidenda z 10 PW: X stawka brutto w wal.: 0.5 stawka podatku: 15% kurs przewalutowania: 4.3', 18.27)).toMatchObject({ gross: 21.5, tax: 3.23 })
    expect(withheld('Dywidenda z 10 PW: X stawka brutto w wal.: 0.5 stawka podatku: 15% kurs przewalutowania: 4.3', 18.2)!.tax).toBe(0)
    expect(withheld('Dywidenda: DP: 2024-06-10 IE0000000001 (ALFA)', 20)).toBeNull()
  })
  it('silnik podatkowy: dopłata = 19% × 21,50 − 3,22 = 0,87 zł (bez podatku u źródła było 19% × 18,28 = 3,47 zł)', () => {
    const f = parseMbankCsv(head + row('15%', '18,28'))
    const accounts = new Map([[f.tx[0].account, { key: f.tx[0].account, broker: 'mBank', number: '11112222', label: 'mBank', wrapper: 'Zwykły' as const }]])
    const e = new TaxEngine(f.tx, accounts, new FX({}, {}, null), new Map(), [], {})
    expect(e.dividends(2024)[0]).toMatchObject({ gross: 21.5, wht: 3.22, source: 'zagranica' })
    expect(e.dividends(2024)[0].due).toBeCloseTo(0.865, 3)
  })
})

describe('P4-1: plik wczytany przed zmianą i wczytany ponownie', () => {
  const csv = (text: string) => ({ name: 'finanse.csv', size: text.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as unknown as File
  beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.meta.clear(), db.issues.clear()]) })

  it('w bazie jest dywidenda bez podatku (stary zapis): ponowny import dopisuje tylko uzupełnienie i podatek, gotówka bez zmian, trzeci import nic nie dodaje', async () => {
    const { importFile } = await import('../src/importer')
    const text = head + row('15%', '18,28'), parsed = parseMbankCsv(text)
    // stan sprzed zmiany: sam wiersz dywidendy z kwotą wpływu
    await db.tx.add({ ...parsed.tx[0], file: 'finanse.csv' })
    const cash = async () => +(await db.tx.toArray()).reduce((s, t) => s + t.amount, 0).toFixed(2)
    expect(await cash()).toBe(18.28)
    await importFile(csv(text))
    let all = await db.tx.toArray()
    expect(all.map(t => [t.type, t.amount]).sort()).toEqual([['DIVIDEND', 18.28], ['DIVIDEND', 3.22], ['WHT', -3.22]].sort())
    expect(await cash()).toBe(18.28)
    await importFile(csv(text))
    all = await db.tx.toArray()
    expect(all).toHaveLength(3)
  })
})
