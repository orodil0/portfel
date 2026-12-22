import { describe, expect, it } from 'vitest'
import { columnsOf, detectDelimiter, guessHeaderRow, splitCsv, tableFromText, decodeText } from '../src/mapping/read'
import { detectDateOrder, detectDecimal, parseCurrency, parseDate, parseNumber, dateText } from '../src/mapping/parse'
import { guessType, typeValues, mappingProblems, requiredFields, sampleRows, suggestMapping, toTemplateCsv, validate, type Mapping } from '../src/mapping/convert'
import { anonHeader, issueUrl, issuesBase, schemaReport, MAX_URL } from '../src/mapping/share'
import { parseCsv } from '../src/core/parsers/csv'

// Dane fikcyjne. Plik z dwoma wierszami opisu nad nagłówkiem, kwoty po amerykańsku, daty dzień/miesiąc/rok.
const BROKER = `Account statement,,,,,,
Generated for client,,,,,,
Trade Date,Action,Ticker,Shares,Price,Total,Ccy
15/03/2026 10:15,Buy,AAA,10,"1,250.50","12,505.00",USD
20/06/2026,Dividend,AAA,,,12.40,USD
20/06/2026,Tax,AAA,,,1.86,USD
05/11/2026 16:00,Sell,AAA,4,"1,300.00","5,200.00",USD
01/02/2026,Cash In,,,,"20,000.00",USD
31/12/2026,Summary,,,,,
`

function setup(text = BROKER) {
  const t = tableFromText(text)
  const rows = t.sheets[0].rows
  const header = guessHeaderRow(rows)
  const columns = columnsOf(rows, header)
  return { t, rows, header, columns, m: suggestMapping('', rows, header, columns) }
}
const complete = (m: Mapping): Mapping => ({ ...m, fields: { ...m.fields, rachunek: { value: 'ABC-1' } }, types: { ...m.types, 'cash in': 'DEPOSIT', summary: 'SKIP' }, unsigned: true })

describe('odczyt pliku', () => {
  it('wykrywa separator i obsługuje cudzysłowy', () => {
    expect(detectDelimiter(BROKER)).toBe(',')
    expect(detectDelimiter('a;b;c\n1,5;2;3\n')).toBe(';')
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t')
    expect(splitCsv('a;"b;c";"d ""e"""\n"x\ny";2;3', ';')).toEqual([['a', 'b;c', 'd "e"'], ['x\ny', '2', '3']])
  })
  it('kodowanie: utf-8, a przy błędzie windows-1250', () => {
    expect(decodeText(new TextEncoder().encode('wpłata')).encoding).toBe('utf-8')
    expect(decodeText(new Uint8Array([0x77, 0x70, 0xb3, 0x61, 0x74, 0x61]))).toEqual({ text: 'wpłata', encoding: 'windows-1250' })
  })
  it('proponuje wiersz nagłówków, który nie jest pierwszym wierszem', () => {
    const { header, columns } = setup()
    expect(header).toBe(2)
    expect(columns.map(c => c.name)).toEqual(['Trade Date', 'Action', 'Ticker', 'Shares', 'Price', 'Total', 'Ccy'])
    expect(columns[0].samples).toEqual(['15/03/2026 10:15', '20/06/2026'])
  })
})

describe('formaty', () => {
  it('liczby', () => {
    expect(parseNumber('1 234,56', ',')).toBe(1234.56)
    expect(parseNumber('1.234,56 zł', ',')).toBe(1234.56)
    expect(parseNumber('1,234.56', '.')).toBe(1234.56)
    expect(parseNumber('(12.5)', '.')).toBe(-12.5)
    expect(parseNumber('12,40-', ',')).toBe(-12.4)
    expect(parseNumber('$5', '.')).toBe(5)
    expect(parseNumber('', ',')).toBeNull()
    expect(parseNumber('12.5', ',')).toBeNaN() // kropka nie jest tu separatorem tysięcy
    expect(parseNumber('abc', ',')).toBeNaN()
    expect(parseNumber('1e5', '.')).toBeNaN()
    expect(parseNumber(7.5, ',')).toBe(7.5)
    expect(detectDecimal(['1,250.50', '12.40'])).toEqual({ decimal: '.', sure: true })
    expect(detectDecimal(['61,20', '1 234,5']).decimal).toBe(',')
  })
  it('daty: układ, godzina, daty nieistniejące, strefa, arkusz', () => {
    expect(dateText(parseDate('15/03/2026 10:15', 'dmy')!)).toBe('2026-03-15 10:15:00')
    expect(dateText(parseDate('2026-03-15', 'ymd')!)).toBe('2026-03-15')
    expect(dateText(parseDate('03/15/2026 2:05 PM', 'mdy')!)).toBe('2026-03-15 14:05:00')
    expect(dateText(parseDate('20260315', 'ymd')!)).toBe('2026-03-15')
    expect(parseDate('15/03/2026', 'mdy')).toBeUndefined()
    expect(parseDate('30.02.2026', 'dmy')).toBeUndefined()
    expect(parseDate('29.03.2026 02:30', 'dmy')).toBeUndefined() // noc zmiany czasu na letni
    expect(parseDate('', 'dmy')).toBeNull()
    // chwila ze strefą → czas polski (zimą +1 h)
    expect(dateText(parseDate('2026-01-01T23:30:00Z', 'ymd')!)).toBe('2026-01-02 00:30:00')
    expect(dateText(parseDate(new Date(Date.UTC(2026, 2, 10)), 'ymd')!)).toBe('2026-03-10')
    expect(dateText(parseDate(46091, 'ymd')!)).toBe('2026-03-10') // numer dnia Excela
    expect(detectDateOrder(['15/03/2026', '01/02/2026'])).toMatchObject({ order: 'dmy', ambiguous: false, readable: 2 })
    expect(detectDateOrder(['01/02/2026', '03/04/2026'])).toMatchObject({ order: 'dmy', ambiguous: true })
    expect(detectDateOrder(['2026-03-15']).order).toBe('ymd')
  })
  it('waluta', () => {
    expect(parseCurrency('pln')).toBe('PLN')
    expect(parseCurrency('12,40 EUR')).toBe('EUR')
    expect(parseCurrency('15 zł')).toBe('PLN')
    expect(parseCurrency('12,40')).toBeNull()
  })
})

describe('mapowanie', () => {
  it('podpowiada kolumny, typy i formaty z nagłówków i wartości', () => {
    const { m } = setup()
    expect(m.fields).toMatchObject({ data: { col: 0 }, typ: { col: 1 }, symbol: { col: 2 }, ilosc: { col: 3 }, cena: { col: 4 }, kwota: { col: 5 }, waluta: { col: 6 } })
    expect(m.types).toEqual({ buy: 'BUY', dividend: 'DIVIDEND', tax: 'WHT', sell: 'SELL' })
    expect(m).toMatchObject({ dateOrder: 'dmy', decimal: '.' })
    expect(guessType('Sprzedaż')).toBe('SELL')
    // analiza kolumny typu: użytkownik wskazuje tylko oznaczenia nierozpoznane, z numerem przykładowego wiersza
    expect(typeValues(setup().rows, m).filter(v => !v.known).map(v => [v.text, v.count, v.line])).toEqual([['Cash In', 1, 8], ['Summary', 1, 9]])
    expect(typeValues(setup().rows, m).filter(v => v.known).map(v => v.text)).toEqual(['Buy', 'Dividend', 'Tax', 'Sell'])
  })
  it('nie przepuszcza dalej bez pól wymaganych i bez przypisania każdego typu', () => {
    const { rows, m } = setup()
    const p = mappingProblems(rows, m)
    expect(p).toEqual(['wskaż: Rachunek', 'przypisz typ operacji do: „Cash In”, „Summary”'])
    expect(mappingProblems(rows, complete(m))).toEqual([])
    // krok przypisania kolumn nie zgłasza braków w oznaczeniach operacji – te mają własny krok
    expect(mappingProblems(rows, m, true)).toEqual(['wskaż: Rachunek'])
    // typy z pliku wyznaczają pola wymagane warunkowo
    expect(requiredFields(rows, m)).toEqual(['data', 'typ', 'rachunek', 'waluta', 'symbol', 'ilosc', 'kwota'])
    const onlyCash: Mapping = { ...m, fields: { ...m.fields, typ: { value: 'DEPOSIT' } } }
    expect(requiredFields(rows, onlyCash)).toEqual(['data', 'typ', 'rachunek', 'waluta', 'kwota'])
    const noPrice = complete(m); delete noPrice.fields.cena; delete noPrice.fields.kwota
    expect(mappingProblems(rows, noPrice).join()).toMatch(/wskaż: Kwota.*kupno i sprzedaż wymagają ceny albo kwoty/)
    const dup = complete(m); dup.fields.cena = { col: 5 }
    expect(mappingProblems(rows, dup)).toEqual(['ta sama kolumna wybrana dla: Cena, Kwota'])
  })
  it('walidacja: poprawne, pominięte i błędne wiersze z numerem wiersza w pliku', () => {
    const { rows, m } = setup()
    const v = validate(rows, complete(m))
    expect(v).toMatchObject({ ok: 5, skipped: 1, errors: 0, empty: 0, dateAmbiguous: false })
    expect(v.checks).toEqual(expect.arrayContaining([{ field: 'kwota', label: 'Kwota', filled: 5, readable: 5 }, { field: 'data', label: 'Data operacji', filled: 6, readable: 6 }]))
    expect(v.results[0]).toMatchObject({ line: 4, status: 'ok', row: { data: '2026-03-15 10:15:00', typ: 'BUY', symbol: 'AAA', ilosc: 10, cena: 1250.5, kwota: null, waluta: 'USD', rachunek: 'ABC-1', broker: 'Inny' } })
    // kwoty bez znaku: podatek dostaje minus, dywidenda i wpłata plus
    expect(v.results.map(r => r.row?.kwota)).toEqual([null, 12.4, -1.86, null, 20000, undefined])
    const bad = validate(tableFromText(BROKER.replace('12.40', 'n/a').replace('05/11/2026 16:00', '31/02/2026')).sheets[0].rows, complete(m))
    expect(bad).toMatchObject({ ok: 3, errors: 2 })
    expect(bad.results.filter(r => r.status === 'error').map(r => [r.line, r.errors])).toEqual([[5, ['Kwota: „n/a” nie jest liczbą']], [7, ['data „31/02/2026” nie daje się odczytać']]])
  })
  it('cena wyliczona z kwoty, gdy plik nie ma kolumny ceny', () => {
    const { rows, m } = setup()
    const c = complete(m); delete c.fields.cena
    const v = validate(rows, c)
    expect(v.results[0]).toMatchObject({ status: 'ok', row: { cena: 1250.5 }, notes: ['cena wyliczona z kwoty i ilości'] })
  })
  it('próbka: 3 różne poprawne wiersze', () => {
    const { rows, m } = setup()
    const v = validate(rows, complete(m))
    const s = sampleRows(v, 3, () => 0.99)
    expect(s.map(r => r.line)).toEqual([6, 7, 8])
    expect(new Set(sampleRows(v).map(r => r.line)).size).toBe(3)
    expect(sampleRows(v, 10)).toHaveLength(5)
  })
  it('wynik w układzie szablonu przechodzi przez parser importu bez zmian wartości', () => {
    const { rows, m } = setup()
    const c = complete(m); c.fields.nazwa = { value: 'Spółka; "Test"' }
    const parsed = parseCsv(toTemplateCsv(validate(rows, c)))
    expect(parsed).toHaveLength(5)
    expect(parsed[0]).toMatchObject({ broker: 'Inny', number: 'ABC-1', type: 'BUY', symbol: 'AAA', quantity: 10, price: 1250.5, currency: 'USD', date: '2026-03-15T09:15:00.000Z', name: "Spółka; 'Test'" })
    expect(parsed.map(r => r.amount)).toEqual([0, 12.4, -1.86, 0, 20000])
  })
})

describe('schemat do zgłoszenia', () => {
  it('zawiera nazwy kolumn, mapowanie i formaty, a nie zawiera żadnej wartości z pliku', () => {
    const { t, rows, columns, m } = setup()
    const r = schemaReport(t, rows, columns, complete(m), { build: 'abc1234' })
    expect(r.title).toBe('[Mapowanie] Nowy układ pliku: csv, 7 kolumn')
    expect(r.body).toContain('| Data operacji (`data`) | Trade Date |')
    expect(r.body).toContain('| Rachunek (`rachunek`) | (stała wartość wpisana przez użytkownika) |')
    expect(r.body).toContain('układ daty: dzień.miesiąc.rok')
    expect(r.body).toContain('| 6 | Total | liczby |')
    for (const secret of ['ABC-1', 'AAA', '1,250.50', '12,505', '20,000', '15/03/2026', 'Cash In', 'Account statement', 'USD']) expect(r.body).not.toContain(secret)
    // słownik typów tylko po osobnej zgodzie
    expect(schemaReport(t, rows, columns, complete(m), { typeDictionary: true }).body).toContain('| Cash In | DEPOSIT (Wpłata) |')
  })
  it('czyści nagłówki, które wyglądają na dane', () => {
    expect(anonHeader('Rachunek 12345678')).toBe('Rachunek ######')
    expect(anonHeader('jan@example.com saldo')).toBe('[e-mail] saldo')
    expect(anonHeader('2026-03-15')).toBe('[wartość]')
    expect(anonHeader('')).toBe('(bez nazwy)')
  })
  it('adres zgłoszenia wynika z adresu aplikacji i mieści się w limicie', () => {
    expect(issuesBase({ hostname: 'konto.github.io', pathname: '/portfel/' })).toBe('https://github.com/konto/portfel/issues/new')
    expect(issuesBase({ hostname: 'localhost', pathname: '/' })).toBeNull()
    const u = issueUrl('https://github.com/konto/portfel/issues/new', { title: 'T', body: Array.from({ length: 900 }, (_, i) => `| ${i} | Kolumna numer ${i} | tekst |`).join('\n') })
    expect(u.length).toBeLessThanOrEqual(MAX_URL)
    expect(decodeURIComponent(u)).toContain('[treść skrócona')
    expect(issueUrl('https://x/issues/new', { title: 'A b', body: 'c\nd' })).toBe('https://x/issues/new?title=A%20b&body=c%0Ad')
  })
})
