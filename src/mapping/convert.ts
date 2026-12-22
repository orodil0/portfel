/** Mapowanie kolumn dowolnego pliku na dane aplikacji, walidacja i zapis w układzie szablonu CSV (wejście importera). */
import { TEMPLATE_COLS } from '../core/parsers/csv'
import { norm } from '../core/parsers/columns'
import { TX_PL, TX_TYPES, type TxType } from '../core/types'
import { AMOUNT_SIGN, signedAmount, txProblems } from '../core/validate'
import { warsawInstant } from '../core/bookDay'
import { cellText, type Column } from './read'
import { dateText, detectDateOrder, detectDecimal, parseCurrency, parseDate, parseNumber, type DateOrder, type Decimal } from './parse'

/** Dane, które zbiera aplikacja – te same co kolumny szablonu CSV. */
export type FieldKey = 'data' | 'typ' | 'rachunek' | 'waluta' | 'symbol' | 'ilosc' | 'cena' | 'kwota' | 'prowizja' | 'broker' | 'isin' | 'nazwa' | 'notatka'

export interface FieldDef {
  key: FieldKey
  label: string
  hint: string
  /** Zawsze wymagane. Pola wymagane warunkowo (zależnie od typów operacji w pliku) wylicza `requiredFields`. */
  required: boolean
  /** Zamiast kolumny można wpisać jedną wartość dla całego pliku. */
  constant?: 'text' | 'type' | 'currency'
  kind: 'text' | 'number' | 'date' | 'type' | 'currency'
  /** Znane nazwy nagłówka (po normalizacji) – tylko do podpowiedzi. */
  syn: string[]
}

export const FIELDS: FieldDef[] = [
  { key: 'data', label: 'Data operacji', hint: 'dzień, opcjonalnie z godziną', required: true, kind: 'date',
    syn: ['data', 'date', 'data operacji', 'data transakcji', 'czas', 'time', 'data i czas', 'trade date', 'data zawarcia', 'datetime', 'data ksiegowania'] },
  { key: 'typ', label: 'Typ operacji', hint: 'kupno, sprzedaż, dywidenda, wpłata…', required: true, constant: 'type', kind: 'type',
    syn: ['typ', 'type', 'rodzaj', 'operacja', 'typ operacji', 'rodzaj operacji', 'transaction type', 'action', 'k/s', 'kierunek', 'strona', 'side', 'activity'] },
  { key: 'rachunek', label: 'Rachunek', hint: 'numer albo własna nazwa rachunku', required: true, constant: 'text', kind: 'text',
    syn: ['rachunek', 'nr rachunku', 'numer rachunku', 'account', 'konto', 'account number', 'account id'] },
  { key: 'waluta', label: 'Waluta', hint: 'kod, np. PLN, EUR, USD', required: true, constant: 'currency', kind: 'currency',
    syn: ['waluta', 'currency', 'ccy', 'waluta rozliczenia', 'waluta transakcji'] },
  { key: 'symbol', label: 'Papier (symbol)', hint: 'wymagany przy kupnie, sprzedaży i podziale', required: false, kind: 'text',
    syn: ['symbol', 'ticker', 'walor', 'papier', 'instrument', 'kod', 'security', 'nazwa waloru'] },
  { key: 'ilosc', label: 'Ilość', hint: 'liczba sztuk; przy podziale: ile nowych akcji za 1 starą', required: false, kind: 'number',
    syn: ['ilosc', 'liczba', 'quantity', 'qty', 'wolumen', 'volume', 'shares', 'units', 'liczba sztuk', 'szt'] },
  { key: 'cena', label: 'Cena', hint: 'cena jednej sztuki w walucie operacji', required: false, kind: 'number',
    syn: ['cena', 'price', 'kurs', 'cena jednostkowa', 'unit price', 'kurs transakcji'] },
  { key: 'kwota', label: 'Kwota', hint: 'wymagana przy operacjach gotówkowych; przy kupnie i sprzedaży zastępuje brakującą cenę', required: false, kind: 'number',
    syn: ['kwota', 'amount', 'wartosc', 'value', 'kwota operacji', 'total', 'wartosc transakcji', 'net amount', 'kwota netto'] },
  { key: 'prowizja', label: 'Prowizja', hint: 'koszt zlecenia', required: false, kind: 'number',
    syn: ['prowizja', 'commission', 'fee', 'oplata', 'fees', 'koszt', 'prowizje'] },
  { key: 'broker', label: 'Broker', hint: 'nazwa domu maklerskiego (puste = „Inny”)', required: false, constant: 'text', kind: 'text',
    syn: ['broker', 'dom maklerski', 'biuro maklerskie', 'bank'] },
  { key: 'isin', label: 'ISIN', hint: 'międzynarodowy kod papieru', required: false, kind: 'text', syn: ['isin', 'kod isin'] },
  { key: 'nazwa', label: 'Nazwa papieru', hint: 'pełna nazwa', required: false, kind: 'text', syn: ['nazwa', 'name', 'nazwa instrumentu', 'description', 'opis papieru'] },
  { key: 'notatka', label: 'Notatka', hint: 'dowolny opis', required: false, kind: 'text', syn: ['notatka', 'note', 'opis', 'komentarz', 'comment', 'tytul', 'uwagi'] },
]
export const FIELD = Object.fromEntries(FIELDS.map(f => [f.key, f])) as Record<FieldKey, FieldDef>

export type Source = { col: number } | { value: string }
export type TypeChoice = TxType | 'SKIP'
export interface Mapping {
  sheet: string
  /** Wiersz nagłówków, licząc od 0. */
  header: number
  fields: Partial<Record<FieldKey, Source>>
  /** Wartość z kolumny typu (po normalizacji) → typ operacji albo pominięcie takich wierszy. */
  types: Record<string, TypeChoice>
  dateOrder: DateOrder
  decimal: Decimal
  /** Kwoty w pliku są bez znaku – znak nadaje typ operacji (wypłata, opłata i podatek na minus). */
  unsigned: boolean
}

const TYPE_SYN: Record<TxType, string[]> = {
  BUY: ['buy', 'kupno', 'k', 'b', 'zakup', 'nabycie', 'bought', 'purchase', 'kup'],
  SELL: ['sell', 'sprzedaz', 's', 'zbycie', 'sold', 'sale', 'sprzedaj'],
  DIVIDEND: ['dividend', 'dywidenda', 'dywidendy', 'dividends', 'div'],
  WHT: ['wht', 'withholding tax', 'podatek u zrodla', 'podatek', 'tax', 'podatek od dywidendy', 'dividend tax'],
  FEE: ['fee', 'oplata', 'prowizja', 'commission', 'fees', 'oplaty'],
  INTEREST: ['interest', 'odsetki'],
  INTEREST_TAX: ['interest tax', 'podatek od odsetek'],
  DEPOSIT: ['deposit', 'wplata', 'zasilenie', 'wplata srodkow'],
  WITHDRAWAL: ['withdrawal', 'wyplata', 'withdraw', 'wyplata srodkow'],
  TRANSFER: ['transfer', 'przelew', 'przewalutowanie', 'przelew wlasny'],
  SPLIT: ['split', 'podzial', 'scalenie'],
}
/** Podpowiedź typu operacji dla wartości z pliku (nazwa typu aplikacji albo znane słowo). */
export function guessType(value: string): TxType | undefined {
  const n = norm(value)
  return TX_TYPES.find(t => norm(t) === n || norm(TX_PL[t]) === n || TYPE_SYN[t].includes(n))
}

const col = (m: Mapping, k: FieldKey) => { const s = m.fields[k]; return s && 'col' in s ? s.col : undefined }
const dataRows = (rows: unknown[][], m: Mapping) => rows.slice(m.header + 1)
const columnValues = (rows: unknown[][], m: Mapping, j: number) => dataRows(rows, m).map(r => r?.[j]).filter(v => cellText(v) !== '')

export interface TypeValue {
  key: string
  /** Oryginalny zapis w pliku. */
  text: string
  /** Liczba wierszy z tym oznaczeniem. */
  count: number
  /** Numer pierwszego wiersza pliku z tym oznaczeniem (od 1) – do pokazania przykładu. */
  line: number
  /** Aplikacja zna to oznaczenie i sama proponuje operację; pozostałe wskazuje użytkownik. */
  known: boolean
}
/** Analiza kolumny typu: różne oznaczenia (po normalizacji) z liczbą wierszy, przykładem i informacją, czy aplikacja je rozpoznaje. */
export function typeValues(rows: unknown[][], m: Mapping): TypeValue[] {
  const j = col(m, 'typ')
  if (j === undefined) return []
  const out = new Map<string, TypeValue>()
  rows.forEach((r, i) => {
    if (i <= m.header) return
    const text = cellText(r?.[j])
    if (!text) return
    const key = norm(text) || text
    const e = out.get(key) ?? { key, text, count: 0, line: i + 1, known: !!guessType(text) }
    e.count++; out.set(key, e)
  })
  return [...out.values()]
}
/** Więcej różnych wartości oznacza, że jako typ wskazano niewłaściwą kolumnę. */
export const MAX_TYPE_VALUES = 40

/** Pierwsza propozycja: kolumny po nazwach nagłówków, formaty z wartości. Wszystko do zmiany przez użytkownika. */
export function suggestMapping(sheet: string, rows: unknown[][], header: number, columns: Column[]): Mapping {
  const m: Mapping = { sheet, header, fields: {}, types: {}, dateOrder: 'ymd', decimal: ',', unsigned: false }
  const used = new Set<number>()
  for (const exact of [true, false]) for (const f of FIELDS) {
    if (m.fields[f.key]) continue
    const hit = columns.find(c => !used.has(c.index) && c.name && (exact ? f.syn.includes(norm(c.name)) : f.syn.some(s => s.length > 3 && ` ${norm(c.name)} `.includes(` ${s} `))))
    if (hit) { m.fields[f.key] = { col: hit.index }; used.add(hit.index) }
  }
  return refreshFormats(rows, m, true)
}

/** Po zmianie kolumn: uzupełnia przypisania typów o nowe wartości, a przy `formats` wykrywa układ dat i separator dziesiętny. */
export function refreshFormats(rows: unknown[][], m: Mapping, formats = false): Mapping {
  const out: Mapping = { ...m, types: { ...m.types } }
  const values = typeValues(rows, out)
  if (values.length <= MAX_TYPE_VALUES) for (const v of values) if (!(v.key in out.types)) { const g = guessType(v.text); if (g) out.types[v.key] = g }
  if (formats) {
    const d = col(out, 'data')
    if (d !== undefined) out.dateOrder = detectDateOrder(columnValues(rows, out, d)).order
    const nums = (['ilosc', 'cena', 'kwota', 'prowizja'] as const).flatMap(k => { const j = col(out, k); return j === undefined ? [] : columnValues(rows, out, j) })
    if (nums.length) out.decimal = detectDecimal(nums).decimal
  }
  return out
}

/** Typy operacji, które wynikają z bieżącego mapowania (stała wartość albo przypisania wartości z kolumny). */
export function mappedTypes(rows: unknown[][], m: Mapping): TxType[] {
  const s = m.fields.typ
  if (!s) return []
  if ('value' in s) return TX_TYPES.includes(s.value as TxType) ? [s.value as TxType] : []
  const present = new Set(typeValues(rows, m).map(v => v.key))
  return [...new Set(Object.entries(m.types).filter(([k, t]) => present.has(k) && t !== 'SKIP').map(([, t]) => t as TxType))]
}
const TRADE: TxType[] = ['BUY', 'SELL']
const isCash = (t: TxType) => t !== 'BUY' && t !== 'SELL' && t !== 'SPLIT'

/** Pola wymagane przy tym mapowaniu: cztery stałe oraz te, których potrzebują typy operacji występujące w pliku. */
export function requiredFields(rows: unknown[][], m: Mapping): FieldKey[] {
  const req = FIELDS.filter(f => f.required).map(f => f.key)
  const types = mappedTypes(rows, m)
  if (types.some(t => !isCash(t))) req.push('symbol', 'ilosc')
  if (types.some(isCash)) req.push('kwota')
  return req
}

/**
 * Braki, które blokują przejście dalej. Pusta lista = mapowanie kompletne.
 * `columnsOnly` – krok przypisania kolumn: bez braków w przypisaniu oznaczeń operacji (to osobny, następny krok).
 */
export function mappingProblems(rows: unknown[][], m: Mapping, columnsOnly = false): string[] {
  const p: string[] = []
  const set = (k: FieldKey) => { const s = m.fields[k]; return !!s && ('col' in s || s.value.trim() !== '') }
  const missing = requiredFields(rows, m).filter(k => !set(k))
  if (missing.length) p.push(`wskaż: ${missing.map(k => FIELD[k].label).join(', ')}`)
  const types = mappedTypes(rows, m)
  if (types.some(t => TRADE.includes(t)) && !set('cena') && !set('kwota')) p.push('kupno i sprzedaż wymagają ceny albo kwoty (z kwoty i ilości aplikacja wyliczy cenę)')
  const t = m.fields.typ
  if (t && 'col' in t) {
    const values = typeValues(rows, m)
    if (values.length > MAX_TYPE_VALUES) p.push(`kolumna typu operacji ma ${values.length} różnych wartości – to raczej nie jest typ operacji`)
    else if (!columnsOnly) {
      const open = values.filter(v => !m.types[v.key])
      if (open.length) p.push(`przypisz typ operacji do: ${open.map(v => `„${v.text}”`).join(', ')}`)
      if (values.length && values.every(v => m.types[v.key] === 'SKIP')) p.push('wszystkie wiersze są oznaczone jako pomijane')
    }
  } else if (t && 'value' in t && !TX_TYPES.includes(t.value as TxType)) p.push('wybierz typ operacji')
  const cur = m.fields.waluta
  if (cur && 'value' in cur && cur.value.trim() && !/^[A-Za-z]{3}$/.test(cur.value.trim())) p.push('waluta to trzyliterowy kod, np. PLN')
  // jedna kolumna dla dwóch danych to zwykle pomyłka; wyjątek: waluta zapisana razem z kwotą albo ceną
  const byCol = new Map<number, FieldKey[]>()
  for (const f of FIELDS) { const j = col(m, f.key); if (j !== undefined) byCol.set(j, [...(byCol.get(j) ?? []), f.key]) }
  for (const keys of byCol.values()) {
    const rest = keys.filter(k => k !== 'waluta')
    const textual = rest.every(k => FIELD[k].kind === 'text')
    if (rest.length > 1 && !textual) p.push(`ta sama kolumna wybrana dla: ${rest.map(k => FIELD[k].label).join(', ')}`)
  }
  if (!dataRows(rows, m).some(r => (r ?? []).some(c => cellText(c) !== ''))) p.push('pod wierszem nagłówków nie ma danych')
  return p
}

/** Wiersz po mapowaniu – w układzie szablonu CSV aplikacji. */
export interface MappedRow {
  data: string; broker: string; rachunek: string; typ: TxType; symbol: string
  ilosc: number | null; cena: number | null; waluta: string; prowizja: number | null; kwota: number | null
  isin: string; nazwa: string; notatka: string
}
export interface RowResult {
  /** Numer wiersza w pliku (od 1, jak w arkuszu). */
  line: number
  status: 'ok' | 'skip' | 'error'
  row?: MappedRow
  errors: string[]
  /** Co aplikacja zmieniła względem pliku (np. cena wyliczona z kwoty). */
  notes: string[]
}
export interface FormatCheck { field: FieldKey; label: string; filled: number; readable: number }
export interface Validation {
  results: RowResult[]
  ok: number; skipped: number; errors: number; empty: number
  /** Czy komórki zmapowanych kolumn dają się odczytać jako liczby, daty i waluty. */
  checks: FormatCheck[]
  /** Dzień i miesiąc dają się zamienić miejscami w każdym wierszu – układ daty wymaga potwierdzenia. */
  dateAmbiguous: boolean
}

const fmtNum = (n: number) => { const s = String(n); return /e/i.test(s) ? n.toFixed(12).replace(/\.?0+$/, '') : s }

function convertRow(r: unknown[], m: Mapping): Omit<RowResult, 'line'> {
  const errors: string[] = [], notes: string[] = []
  const text = (k: FieldKey) => { const s = m.fields[k]; return !s ? '' : 'col' in s ? cellText(r[s.col]) : s.value.trim() }
  const number = (k: 'ilosc' | 'cena' | 'kwota' | 'prowizja'): number | null => {
    const j = col(m, k)
    if (j === undefined) return null
    const n = parseNumber(r[j], m.decimal)
    if (n !== null && Number.isNaN(n)) { errors.push(`${FIELD[k].label}: „${cellText(r[j])}” nie jest liczbą`); return null }
    return n
  }
  // typ
  const ts = m.fields.typ
  let typ: TxType | undefined
  if (ts && 'value' in ts) typ = ts.value as TxType
  else if (ts) {
    const raw = cellText(r[ts.col])
    const choice = raw ? m.types[norm(raw) || raw] : undefined
    if (choice === 'SKIP') return { status: 'skip', errors: [], notes: [`typ „${raw}” oznaczony jako pomijany`] }
    if (!raw) errors.push('brak typu operacji'); else if (!choice) errors.push(`typ „${raw}” nie ma przypisania`)
    else typ = choice
  }
  // data
  let data = ''
  const dj = col(m, 'data')
  const d = dj === undefined ? null : parseDate(r[dj], m.dateOrder)
  if (d === null) errors.push('brak daty'); else if (d === undefined) errors.push(`data „${cellText(r[dj!])}” nie daje się odczytać`); else data = dateText(d)
  // waluta
  const cs = m.fields.waluta
  const waluta = !cs ? null : 'value' in cs ? cs.value.trim().toUpperCase() : parseCurrency(r[cs.col])
  if (!waluta) errors.push(cs && 'col' in cs && cellText(r[cs.col]) ? `waluta „${cellText(r[cs.col])}” nie jest kodem waluty` : 'brak waluty')
  const rachunek = text('rachunek')
  if (!rachunek) errors.push('brak rachunku')
  const symbol = text('symbol')
  let ilosc = number('ilosc'), cena = number('cena'), kwota = number('kwota'), prowizja = number('prowizja')
  if (typ && !errors.length) {
    if (TRADE.includes(typ)) {
      if (ilosc !== null && ilosc < 0) { ilosc = -ilosc; notes.push('ilość bez znaku') }
      if (cena === null && kwota !== null && ilosc) { cena = Math.abs(kwota) / ilosc; notes.push('cena wyliczona z kwoty i ilości') }
      if (cena !== null && cena < 0) cena = -cena
      if (cena === null) errors.push('kupno/sprzedaż bez ceny i bez kwoty')
      if (prowizja !== null && prowizja < 0) prowizja = -prowizja
      kwota = null
    } else if (typ === 'SPLIT') { cena = null; kwota = null; prowizja = null }
    else {
      if (kwota === null) errors.push('brak kwoty')
      else if (m.unsigned && AMOUNT_SIGN[typ]) kwota = signedAmount(typ, kwota)
      ilosc = null; cena = null; prowizja = null
    }
  }
  if (typ && data && waluta && !errors.length) {
    // ta sama reguła poprawności co w imporcie szablonu CSV – importer nie odrzuci już żadnego wiersza
    const iso = d ? warsawInstant(d.y, d.mo, d.d, d.h ?? 12, d.mi ?? 0, d.s ?? 0) : null
    const probs = txProblems({ date: iso, type: typ, symbol: symbol || undefined, quantity: ilosc ?? 0, price: cena ?? 0, fee: prowizja ?? 0,
      amount: typ === 'DEPOSIT' || typ === 'WITHDRAWAL' ? signedAmount(typ, kwota ?? 0) : kwota ?? 0, currency: waluta, source: 'csv' })
    errors.push(...probs)
    if ((typ === 'DEPOSIT' || typ === 'WITHDRAWAL') && kwota === 0) errors.push('kwota równa zero')
  }
  if (errors.length || !typ || !waluta) return { status: 'error', errors, notes }
  return { status: 'ok', errors, notes, row: { data, broker: text('broker') || 'Inny', rachunek, typ, symbol, ilosc, cena, waluta, prowizja, kwota,
    isin: text('isin'), nazwa: text('nazwa'), notatka: text('notatka') } }
}

/** Krok 3: przelicza wszystkie wiersze pod nagłówkiem i sprawdza formaty kolumn. Niczego nie zapisuje. */
export function validate(rows: unknown[][], m: Mapping): Validation {
  const results: RowResult[] = []
  let empty = 0
  const cols = FIELDS.flatMap(f => { const j = col(m, f.key); return j === undefined ? [] : [j] })
  dataRows(rows, m).forEach((r, i) => {
    r = r ?? []
    if (cols.every(j => cellText(r[j]) === '')) { empty++; return }
    results.push({ line: m.header + 2 + i, ...convertRow(r, m) })
  })
  const checks: FormatCheck[] = []
  for (const f of FIELDS) {
    const j = col(m, f.key)
    if (j === undefined || f.kind === 'text' || f.kind === 'type') continue
    const vals = columnValues(rows, m, j)
    const readable = vals.filter(v => f.kind === 'date' ? !!parseDate(v, m.dateOrder) : f.kind === 'currency' ? !!parseCurrency(v) : !Number.isNaN(parseNumber(v, m.decimal) ?? 0)).length
    checks.push({ field: f.key, label: f.label, filled: vals.length, readable })
  }
  const dj = col(m, 'data')
  const count = (s: RowResult['status']) => results.filter(x => x.status === s).length
  return { results, ok: count('ok'), skipped: count('skip'), errors: count('error'), empty, checks,
    dateAmbiguous: dj !== undefined && detectDateOrder(columnValues(rows, m, dj)).ambiguous }
}

/** Krok 4: losowe wiersze po mapowaniu (bez powtórzeń). `random` wstrzykiwany w testach. */
export function sampleRows(v: Validation, n = 3, random: () => number = Math.random): RowResult[] {
  const pool = v.results.filter(r => r.status === 'ok')
  const out: RowResult[] = []
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(random() * pool.length), 1)[0])
  return out.sort((a, b) => a.line - b.line)
}

const field = (s: string) => { const t = s.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim(); return t.includes(';') ? `"${t}"` : t }
const numField = (n: number | null) => n === null ? '' : fmtNum(n)
/** Poprawne wiersze zapisane dokładnie w układzie szablonu CSV aplikacji – to jedyne, co trafia do importera. */
export function toTemplateCsv(v: Validation): string {
  const lines = v.results.filter(r => r.status === 'ok').map(({ row }) => {
    const x = row!
    const cells: Record<string, string> = { data: x.data, broker: field(x.broker), rachunek: field(x.rachunek), typ: x.typ, symbol: field(x.symbol), ilosc: numField(x.ilosc), cena: numField(x.cena),
      waluta: x.waluta, prowizja: numField(x.prowizja), kwota: numField(x.kwota), isin: field(x.isin), nazwa: field(x.nazwa), notatka: field(x.notatka) }
    return TEMPLATE_COLS.map(c => cells[c] ?? '').join(';')
  })
  return [TEMPLATE_COLS.join(';'), ...lines].join('\n') + '\n'
}

/**
 * Jedyne wejście do importera: plik w układzie szablonu przekazywany istniejącej funkcji importu.
 * Dzięki temu działają wszystkie jej zabezpieczenia (powtórzenia, wybór rachunku, zapis w jednej transakcji).
 */
export function templateFile(original: File, v: Validation): File {
  const name = /\.csv$/i.test(original.name) ? original.name : `${original.name}.csv`
  return new File([toTemplateCsv(v)], name, { type: 'text/csv', lastModified: original.lastModified })
}
