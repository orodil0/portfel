import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Wynik mapowania przechodzi przez prawdziwy importer i prawdziwe Dexie (fake-indexeddb). Dane fikcyjne.
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { importFile } = await import('../src/importer')
const { readTable, columnsOf, guessHeaderRow } = await import('../src/mapping/read')
const { suggestMapping, validate, templateFile } = await import('../src/mapping/convert')
const { loadMapping, saveMapping, MAPPINGS_KEY } = await import('../src/mapping/store')

const TEXT = `Wyciąg z rachunku;;;;;;
Data;Operacja;Walor;Liczba;Kurs;Wartość;Waluta
10.03.2026 10:15;Kupno;PZU;100;61,20;6 120,00;PLN
05.11.2026;Sprzedaż;PZU;40;66,10;2 644,00;PLN
01.02.2026;Wpłata;;;;10 000,00;PLN
`
const file = (text = TEXT, name = 'historia.txt') => new File([text], name)

async function mapped(f: File) {
  const t = await readTable(f)
  const rows = t.sheets[0].rows, header = guessHeaderRow(rows), columns = columnsOf(rows, header)
  const m = suggestMapping('', rows, header, columns)
  m.fields.rachunek = { value: '555' }; m.fields.broker = { value: 'Dom Testowy' }
  return { rows, columns, m, v: validate(rows, m) }
}

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('ręczne mapowanie → importer', () => {
  it('plik nieznany importerowi daje błąd, a po mapowaniu trafia do bazy jako zwykły import CSV', async () => {
    await expect(importFile(file())).rejects.toThrow(/Brak kolumn w CSV/)
    expect(await db.tx.count()).toBe(0)
    const { v } = await mapped(file())
    expect(v).toMatchObject({ ok: 3, errors: 0 })
    const out = templateFile(file(), v)
    expect(out.name).toBe('historia.txt.csv')
    expect(await importFile(out)).toMatch(/^CSV: 3 nowych transakcji \(z 3\)/)
    const tx = await db.tx.orderBy('date').toArray()
    expect(tx.map(t => [t.account, t.type, t.symbol, t.quantity, t.price, t.amount, t.currency, t.source, t.clock])).toEqual([
      ['Dom Testowy|555', 'DEPOSIT', undefined, 0, 0, 10000, 'PLN', 'csv', 'pl'],
      ['Dom Testowy|555', 'BUY', 'PZU', 100, 61.2, 0, 'PLN', 'csv', 'pl'],
      ['Dom Testowy|555', 'SELL', 'PZU', 40, 66.1, 0, 'PLN', 'csv', 'pl'],
    ])
    expect(tx[1].date).toBe('2026-03-10T09:15:00.000Z') // 10:15 czasu polskiego
    expect((await db.accounts.toArray()).map(a => a.key)).toEqual(['Dom Testowy|555'])
  })
  it('ponowne załadowanie tego samego pliku niczego nie dubluje', async () => {
    const { v } = await mapped(file())
    await importFile(templateFile(file(), v))
    expect(await importFile(templateFile(file(), v))).toMatch(/0 nowych transakcji.*3 już było/)
    expect(await db.tx.count()).toBe(3)
  })
  it('zapamiętane mapowanie wraca dla pliku o tych samych kolumnach i wchodzi do ustawień kopii', async () => {
    const { columns, m } = await mapped(file())
    expect(await loadMapping(columns)).toBeNull()
    await saveMapping(columns, m)
    expect(await loadMapping(columns)).toEqual(m)
    const other = await mapped(file(TEXT.replace('Kurs', 'Cena')))
    expect(await loadMapping(other.columns)).toBeNull()
    const { SETTINGS_KEYS } = await import('../src/core/backup')
    expect(SETTINGS_KEYS).toContain(MAPPINGS_KEY)
  })
})

describe('schemat zapisany w dzisiejszym kształcie', () => {
  // zapisany na stałe: zmiana kształtu `manualMappings` albo klucza układu ma wywrócić ten test
  it('nadal się wczytuje i daje te same operacje', async () => {
    await db.meta.put({ key: 'manualMappings', value: {
      '0:data|1:operacja|2:walor|3:liczba|4:kurs|5:wartosc|6:waluta': { at: '2026-12-01T00:00:00.000Z', mapping: {
        sheet: '', header: 1,
        fields: { data: { col: 0 }, typ: { col: 1 }, symbol: { col: 2 }, ilosc: { col: 3 }, cena: { col: 4 }, kwota: { col: 5 }, waluta: { col: 6 }, rachunek: { value: '555' }, broker: { value: 'Dom Testowy' } },
        types: { kupno: 'BUY', sprzedaz: 'SELL', wplata: 'DEPOSIT' }, dateOrder: 'dmy', decimal: ',' } } } })
    const t = await readTable(file())
    const rows = t.sheets[0].rows, columns = columnsOf(rows, guessHeaderRow(rows))
    const mapping = await loadMapping(columns)
    expect(mapping).not.toBeNull()
    await importFile(templateFile(file(), validate(rows, mapping!)))
    expect((await db.tx.toArray()).map(x => x.type).sort()).toEqual(['BUY', 'DEPOSIT', 'SELL'])
  })
})
