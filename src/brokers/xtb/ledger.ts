import type { ImportProblem, Tx, TxType } from '../../core/types'
import type { Sheet } from '../../core/parsers/xtb'
import { cellText, findRole, norm, toDate, toNum, type Aliases, type RoleDef, type Rows, type SheetLayout } from '../../core/parsers/columns'

/** Eksport XTB (xStation → Historia → xlsx, pełny zakres dat) jako księga transakcji.
 *  Źródłem jest arkusz „Cash Operations”: każda operacja ma unikalne ID, więc ponowny lub nakładający się
 *  import niczego nie dubluje i niczego nie gubi. Kwoty w walucie rachunku.
 *  „Open Positions” służy tylko do kontroli: stan z księgi musi się zgadzać ze stanem w raporcie. */

export interface XtbLedger {
  number: string
  currency: string
  asOf: string
  /** Czy plik podaje datę raportu (bez niej asOf = chwila importu, a stan raportowy nie jest zapisywany). */
  asOfKnown: boolean
  tx: Tx[]
  /** Stan pozycji według raportu XTB (do uzgodnienia z księgą na tę samą chwilę). */
  reported: Record<string, number>
  /** Wycena otwartych pozycji z raportu XTB (w walucie rachunku) – źródło bieżących cen. */
  /** `missing`: raport nie podał wartości choć jednej partii – znamy liczbę sztuk, nie wycenę (to nie 0 zł, #9). */
  values: Record<string, { value: number; volume: number; name: string; missing?: boolean }>
  /** IKE/IKZE/OKI według pliku – tylko propozycja, rodzaj rachunku wybiera użytkownik. */
  wrapper?: XtbWrapper
  /** Czy plik ma arkusz otwartych pozycji (bez niego stanu papierów nie da się sprawdzić). */
  positionsChecked: boolean
  /** Saldo gotówki według wiersza „Total”. */
  reportedCash: number | null
  unknown: ImportProblem[]
}

const str = (x: unknown) => (x === null || x === undefined ? '' : String(x).trim())

/** Układ pliku: które arkusze i kolumny zawierają potrzebne dane (z automatu albo wskazany przez użytkownika). */
export interface XtbLayout { cash: SheetLayout; open: SheetLayout | null; number: string; currency: string }

/** Rachunek IKE/IKZE/OKI rozpoznany z kolumny Product albo nazwy pliku (np. „IKE_51163753_…”). */
export type XtbWrapper = 'IKE' | 'IKZE' | 'OKI'
const WRAP = ['IKE', 'IKZE', 'OKI'] as const
export function xtbWrapper(sheets: Sheet[], cash: SheetLayout | undefined, fileName = ''): XtbWrapper | undefined {
  const f = /^(IKE|IKZE|OKI)_/i.exec(fileName.split('/').pop() ?? '')?.[1]?.toUpperCase()
  if (f) return f as XtbWrapper
  if (!cash || !('product' in cash.cols)) return undefined
  const rows = sheets.find(s => s.sheet === cash.sheet)?.data.slice(cash.header + 1) ?? []
  return WRAP.find(w => rows.some(r => str(r?.[cash.cols.product]).toUpperCase() === w))
}

/** Co aplikacja musi wiedzieć z każdego arkusza. Nazwy w wersji angielskiej i polskiej eksportu
 *  oraz starszego układu XTB (kolumny ID | Type | Time | Comment | Symbol | Amount). */
export const XTB_CASH: RoleDef = {
  key: 'cash', label: 'Operacje gotówkowe', required: true,
  sheetSyn: ['cash operations', 'cash operation', 'cash operation history', 'operacje gotowkowe', 'historia operacji gotowkowych', 'operacje'],
  fields: [
    { key: 'type', label: 'Typ operacji', hint: 'np. Deposit, Stock purchase, Dividend', required: true, syn: ['type', 'typ', 'rodzaj', 'typ operacji', 'operation type'] },
    { key: 'time', label: 'Data i godzina', required: true, syn: ['time', 'czas', 'data', 'date', 'data operacji', 'time utc', 'czas utc'] },
    { key: 'amount', label: 'Kwota', hint: 'w walucie rachunku, wpływ +, wydatek −', required: true, syn: ['amount', 'kwota', 'kwota operacji'] },
    { key: 'comment', label: 'Komentarz / opis', hint: 'np. „OPEN BUY CDR.PL 10 @ 251.00” – z niego biorę ilość i cenę', required: true, syn: ['comment', 'komentarz', 'opis', 'description'] },
    { key: 'id', label: 'ID operacji', hint: 'unikalny numer – dzięki niemu ponowny import niczego nie dubluje', required: true, syn: ['id', 'id operacji', 'nr operacji', 'operation id', 'numer'] },
    { key: 'ticker', label: 'Symbol (ticker)', required: false, syn: ['ticker', 'symbol', 'instrument symbol'] },
    { key: 'name', label: 'Nazwa instrumentu', required: false, syn: ['instrument', 'nazwa', 'nazwa instrumentu', 'instrument name'] },
    { key: 'product', label: 'Produkt (My Trades / Investment Plans)', required: false, syn: ['product', 'produkt'] },
    { key: 'position', label: 'ID pozycji', required: false, syn: ['position id', 'id pozycji', 'nr pozycji', 'position'] },
  ],
}
export const XTB_OPEN: RoleDef = {
  key: 'open', label: 'Otwarte pozycje (do kontroli stanu)', required: false,
  sheetSyn: ['open positions', 'open position', 'otwarte pozycje', 'pozycje otwarte'],
  fields: [
    { key: 'ticker', label: 'Symbol (ticker)', required: true, syn: ['ticker', 'symbol'] },
    { key: 'volume', label: 'Liczba papierów', required: true, syn: ['volume', 'wolumen', 'ilosc', 'liczba', 'quantity'] },
    { key: 'value', label: 'Wartość pozycji', hint: 'w walucie rachunku – źródło bieżącej ceny', required: false, syn: ['value', 'wartosc', 'market value', 'wartosc rynkowa'] },
    { key: 'name', label: 'Nazwa instrumentu', required: false, syn: ['instrument/position', 'instrument', 'nazwa', 'instrument name'] },
    { key: 'category', label: 'Kategoria (wiersz podsumowania)', hint: 'XTB wypełnia ją tylko w wierszu sumy dla papieru', required: false, syn: ['category', 'kategoria'] },
    { key: 'side', label: 'Kierunek (BUY/SELL)', required: false, syn: ['type', 'typ', 'kierunek'] },
  ],
}

/** Gdy układ jest nieznany albo niepewny: nic nie importujemy, pytamy użytkownika. */
export interface XtbNeed {
  /** false = nie rozpoznano nawet, że to XTB – najpierw pytanie o format. */
  recognized: boolean
  guess: Partial<XtbLayout>
  missing: { cash: string[]; open: string[] }
  unsure: { cash: string[]; open: string[] }
  reasons: string[]
}

const cellAfter = (rows: Rows, test: (s: string) => boolean) => {
  for (const r of rows) for (let j = 0; j < (r?.length ?? 0) - 1; j++) if (test(norm(r[j]))) return r[j + 1]
  return undefined
}

/** Ustalenie układu pliku. `pick` = wybór użytkownika (zastępuje automat). */
export function resolveXtb(sheets: Sheet[], fileName = '', aliases: Aliases = {}, pick: Partial<XtbLayout> = {}): { layout: XtbLayout } | { need: XtbNeed } {
  const auto = pick.cash ? null : findRole(sheets, XTB_CASH, aliases, 'xtb')
  const cash = pick.cash ?? auto?.layout
  const reqMissing = (role: RoleDef, l?: SheetLayout | null) => l ? role.fields.filter(f => f.required && !(f.key in l.cols)).map(f => f.key) : role.fields.filter(f => f.required).map(f => f.key)
  const openAuto = 'open' in pick ? null : findRole(sheets, XTB_OPEN, aliases, 'xtb', cash ? [cash.sheet] : [])
  // arkusz pozycji jest opcjonalny – bierzemy go automatycznie tylko przy pełnym dopasowaniu
  const open = 'open' in pick ? pick.open ?? null : openAuto && !openAuto.missing.length ? openAuto.layout : null
  const all = cash ? sheets.find(s => s.sheet === cash.sheet)?.data ?? [] : []
  // numer rachunku najpierw z arkusza operacji (w eksporcie IKE arkusz pozycji ma inny numer)
  const rows = [...sheets.filter(s => s.sheet === cash?.sheet), ...sheets.filter(s => s.sheet !== cash?.sheet)].flatMap(s => s.data.slice(0, 12))
  const number = pick.number || str(cellAfter(rows, s => s === 'account number' || s === 'numer rachunku' || s === 'nr rachunku' || s === 'account')) || (/_(\d+)_/.exec(fileName)?.[1] ?? '')
  const fileCur = /^([A-Z]{3})_/.exec(fileName.split('/').pop() ?? '')?.[1] ?? ''
  let currency = pick.currency || (WRAP.includes(fileCur as XtbWrapper) ? '' : fileCur)
  const opRows = sheets.find(s => s.sheet === open?.sheet)?.data ?? sheets.find(s => norm(s.sheet) === 'open positions')?.data ?? []
  for (const r of opRows) if (norm(r?.[1]) === 'open position value' && /^[A-Z]{3}$/.test(str(r?.[3]))) currency ||= str(r[3])
  if (!currency) { const c = str(cellAfter(rows, s => s === 'currency' || s === 'waluta' || s === 'waluta rachunku')); if (/^[A-Z]{3}$/.test(c)) currency = c }
  // IKE/IKZE/OKI w XTB prowadzone są w złotych; eksport nie podaje wtedy waluty
  if (!currency && cash && xtbWrapper(sheets, cash, fileName)) currency = 'PLN'

  const missing = { cash: reqMissing(XTB_CASH, cash), open: open ? reqMissing(XTB_OPEN, open) : [] }
  const unsure = { cash: auto?.unsure ?? [], open: [] as string[] }
  const reasons: string[] = []
  if (!cash) reasons.push('nie znalazłem arkusza z operacjami gotówkowymi')
  else {
    if (missing.cash.length) reasons.push(`brak kolumn: ${missing.cash.map(k => XTB_CASH.fields.find(f => f.key === k)!.label).join(', ')}`)
    if (unsure.cash.length) reasons.push(`niepewne kolumny: ${unsure.cash.map(k => `${XTB_CASH.fields.find(f => f.key === k)!.label} → „${str(all[cash.header]?.[cash.cols[k]])}”`).join(', ')}`)
  }
  if (missing.open.length) reasons.push('arkusz pozycji bez wymaganych kolumn')
  if (!number) reasons.push('brak numeru rachunku')
  if (!/^[A-Z]{3}$/.test(currency)) reasons.push('brak waluty rachunku')
  const recognized = !!cash && (missing.cash.length <= 2)
  if (reasons.length) return { need: { recognized, guess: { cash, open, number, currency }, missing, unsure, reasons } }
  return { layout: { cash: cash!, open, number, currency } }
}

/** Plik nie pasuje do oczekiwanego układu – import wstrzymany, użytkownik wskazuje kolumny. */
export class XtbLayoutError extends Error {
  constructor(public need: XtbNeed) { super(`układ pliku XTB nierozpoznany: ${need.reasons.join('; ')}`) }
}

/** „OPEN BUY SCW.PL 10 @ 251.00”, „CLOSE BUY 7/9 @ 272.00” (ticker bywa pominięty; 7 z lotu 9). */
const TRADE = /^(OPEN|CLOSE) (BUY|SELL)(?: (\S+))? ([\d.]+)(?:\/([\d.]+))? @ ([\d.]+)$/

type Kind = { type: TxType; note?: string }
const KINDS: Record<string, Kind> = {
  'deposit': { type: 'DEPOSIT' },
  'ike deposit': { type: 'DEPOSIT', note: 'wpłata IKE' },
  'ikze deposit': { type: 'DEPOSIT', note: 'wpłata IKZE' },
  'withdrawal': { type: 'WITHDRAWAL' },
  'subaccount transfer': { type: 'TRANSFER', note: 'przelew między podkontami XTB' },
  'transfer': { type: 'TRANSFER', note: 'przewalutowanie między rachunkami XTB' },
  'dividend': { type: 'DIVIDEND' },
  'divident': { type: 'DIVIDEND' },
  'withholding tax': { type: 'WHT' },
  'free funds interest': { type: 'INTEREST' },
  'free funds interest tax': { type: 'INTEREST_TAX' },
  'sec fee': { type: 'FEE', note: 'opłata SEC (USA)' },
  'tax iftt': { type: 'FEE', note: 'podatek od transakcji finansowych (FTT)' },
  'correction': { type: 'FEE', note: 'korekta opłaty' },
  // polska wersja eksportu – nazwy niepotwierdzone na prawdziwym pliku; nieznane trafiają do „Do poprawy”
  'wplata': { type: 'DEPOSIT' },
  'wplata ike': { type: 'DEPOSIT', note: 'wpłata IKE' },
  'wplata ikze': { type: 'DEPOSIT', note: 'wpłata IKZE' },
  'wyplata': { type: 'WITHDRAWAL' },
  'dywidenda': { type: 'DIVIDEND' },
  'podatek u zrodla': { type: 'WHT' },
  'odsetki od wolnych srodkow': { type: 'INTEREST' },
  'podatek od odsetek': { type: 'INTEREST_TAX' },
}
/** Kupno/sprzedaż papierów (ilość i cena z komentarza). */
const TRADES = new Set(['stock purchase', 'stock sell', 'stock sale', 'stocks/etf purchase', 'stocks/etf sale', 'stocks/etf sell', 'etf purchase', 'etf sell', 'etf sale',
  'zakup akcji', 'sprzedaz akcji', 'zakup akcji/etf', 'sprzedaz akcji/etf'])

export function parseXtbLedger(sheets: Sheet[], fileName = '', layout?: XtbLayout): XtbLedger {
  if (!layout) { const r = resolveXtb(sheets, fileName); if ('need' in r) throw new XtbLayoutError(r.need); layout = r.layout }
  const { number, currency } = layout
  const co = sheets.find(s => s.sheet === layout!.cash.sheet)?.data ?? []
  const op = layout.open ? sheets.find(s => s.sheet === layout!.open!.sheet)?.data ?? [] : []
  const asOfCell = toDate(cellAfter(sheets.flatMap(s => s.data.slice(0, 12)), s => s.startsWith('data as of') || s.startsWith('dane na dzien') || s.startsWith('stan na')))
  const asOf = asOfCell ? asOfCell.toISOString() : new Date().toISOString()
  const account = `XTB|${number}`

  const tx: Tx[] = [], unknown: XtbLedger['unknown'] = []
  let reportedCash: number | null = null
  const h = layout.cash.header, c = layout.cash.cols, sheetName = layout.cash.sheet
  const at = (r: unknown[], k: string) => k in c ? r?.[c[k]] : undefined
  for (let i = h + 1; i < co.length; i++) {
    const r = co[i] ?? []
    const kind = str(at(r, 'type')), lower = norm(kind)
    if (lower === 'total' || lower === 'suma' || lower === 'razem' || (!kind && r.some(x => ['total', 'suma', 'razem'].includes(norm(x))))) { reportedCash = toNum(at(r, 'amount')); continue }
    const when = toDate(at(r, 'time'))
    if (!kind || !when) continue
    const date = when.toISOString(), amount = toNum(at(r, 'amount')), comment = str(at(r, 'comment'))
    const symbol = str(at(r, 'ticker')) || undefined, name = str(at(r, 'name')) || undefined
    const product = str(at(r, 'product')), id = str(at(r, 'id'))
    const where = `${sheetName}, wiersz ${i + 1}${id ? `, ID ${id}` : ''}`
    const raw = r.map(cellText).join(' | ')
    const prob = { where, date, symbol: symbol ?? name, amount, currency, raw }
    if (!id || isNaN(amount)) { unknown.push({ ...prob, amount: isNaN(amount) ? undefined : amount, level: 'error', reason: !id ? 'brak ID operacji – wiersz pominięty' : 'nie da się odczytać kwoty – wiersz pominięty' }); continue }
    const base = { account, date, symbol, name, currency, fee: 0, source: 'xtb' as const, extId: `xtb:${number}:${id}` }
    if (TRADES.has(lower)) {
      const m = TRADE.exec(comment)
      if (!m) { unknown.push({ ...prob, level: 'error', reason: `nie rozpoznano opisu transakcji „${comment}” – brak ilości lub ceny` }); continue }
      const qty = Number(m[4]), sell = m[1] === 'CLOSE'
      tx.push({ ...base, type: sell ? 'SELL' : 'BUY', symbol: symbol ?? m[3], quantity: qty, price: Math.abs(amount) / qty, amount: 0,
        note: [product === 'Investment Plans' ? 'Plan inwestycyjny' : '', str(at(r, 'position')) && `pozycja ${str(at(r, 'position'))}`].filter(Boolean).join(' · ') })
      continue
    }
    const k = KINDS[lower]
    if (!k) { unknown.push({ ...prob, level: 'warning', extId: base.extId, reason: `nieznany typ operacji XTB „${kind}” – zaimportowano jako ${amount < 0 ? 'opłatę' : 'odsetki'}, sprawdź` }); tx.push({ ...base, type: amount < 0 ? 'FEE' : 'INTEREST', quantity: 0, price: 0, amount, note: `nieznany typ XTB: ${kind}` }); continue }
    tx.push({ ...base, type: k.type, quantity: 0, price: 0, amount, note: [k.note, comment].filter(Boolean).join(' · ').slice(0, 160) })
  }

  const reported: Record<string, number> = {}
  const values: XtbLedger['values'] = {}
  if (layout.open) {
    const o = layout.open.cols
    const g = (r: unknown[], k: string) => k in o ? r?.[o[k]] : undefined
    // XTB podaje wiersz sumy (z kategorią) i pod nim pojedyncze pozycje – liczymy tylko jeden z nich
    const keep = (r: unknown[]) => 'category' in o ? !!str(g(r, 'category')) : 'side' in o ? !!str(g(r, 'side')) : true
    for (const r of op.slice(layout.open.header + 1)) {
      const t = str(g(r, 'ticker')), vol = toNum(g(r, 'volume'))
      if (!t || !vol || isNaN(vol) || !keep(r)) continue
      reported[t] = (reported[t] ?? 0) + vol
      const v = values[t] ?? { value: 0, volume: 0, name: str(g(r, 'name')) }
      // brak kolumny albo pusta komórka wartości to brak wyceny; jawne 0 zostaje zerem
      const cell = g(r, 'value'), val = cell === undefined || cell === null || String(cell).trim() === '' ? NaN : toNum(cell)
      if (isNaN(val)) v.missing = true; else v.value += val
      v.volume += vol; values[t] = v
    }
  }
  return { number, currency, asOf, asOfKnown: !!asOfCell, tx, reported, values, reportedCash, unknown, positionsChecked: !!layout.open, wrapper: xtbWrapper(sheets, layout.cash, fileName) }
}

/** Uzgodnienie na tę samą chwilę (koniec eksportu): ilości z księgi vs raport XTB, saldo gotówki vs „Total”. */
export function reconcileXtb(l: XtbLedger) {
  const qty: Record<string, number> = {}
  let cash = 0
  for (const t of l.tx) {
    if (t.type === 'BUY') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) + t.quantity; cash -= t.quantity * t.price }
    else if (t.type === 'SELL') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) - t.quantity; cash += t.quantity * t.price }
    else cash += t.amount
  }
  const symbols = new Set(l.positionsChecked === false ? [] : [...Object.keys(qty), ...Object.keys(l.reported)])
  const diffs = [...symbols].map(s => ({ symbol: s, ledger: +(qty[s] ?? 0).toFixed(6), reported: l.reported[s] ?? 0 }))
    .filter(d => Math.abs(d.ledger - d.reported) > 1e-6)
  return { diffs, cash: +cash.toFixed(2), reportedCash: l.reportedCash, cashDiff: l.reportedCash === null ? null : +(cash - l.reportedCash).toFixed(2) }
}

/** Ocena, czy import może bezpiecznie zastąpić dane XTB z wersji 0.1 (audyt #8, wariant właściciela). */
export interface XtbReplaceRisk {
  oldCount: number
  rawCount: number
  oldRange: [string, string] | null
  fileRange: [string, string] | null
  /** Stare wpisy (każdego typu), których nie ma w pliku: dzień + typ + papier + ilość lub kwota. */
  uncovered: { date: string; type: string; symbol: string; quantity?: number; amount?: number }[]
  /** Stare wpisy bez dokładnego odpowiednika, ale o tej samej sumie dnia co wpisy z pliku (inne pogrupowanie częściowych wykonań) – pokazywane, nie blokują. */
  ambiguous: number
  /** Stare wpisy z ręczną korektą, notatką albo zmianą – nie przejdą na nowe wpisy. */
  manual?: { date: string; type: string; symbol: string; note?: string }[]
  /** Powody wątpliwości; pusta lista = zastąpienie bezpieczne. */
  reasons: string[]
}

const day = (d: string) => d.slice(0, 10)
const range = (tx: Tx[]): [string, string] | null => tx.length ? [day(tx.reduce((a, t) => t.date < a ? t.date : a, tx[0].date)), day(tx.reduce((a, t) => t.date > a ? t.date : a, tx[0].date))] : null

/**
 * Zastąpienie starej historii wymaga dowodu kompletności nowej: plik ma operacje, saldo kontrolne istnieje
 * i zgadza się, pozycje zgadzają się z raportem, a każda stara operacja kupna/sprzedaży ma odpowiednik w pliku.
 * Brak danych do porównania NIE oznacza zgodności.
 */
export function xtbReplaceRisk(old: Tx[], rawCount: number, l: XtbLedger, r = reconcileXtb(l)): XtbReplaceRisk {
  const reasons: string[] = []
  const trade = (t: Tx) => t.type === 'BUY' || t.type === 'SELL'
  const val = (t: Tx) => trade(t) ? t.quantity : t.amount
  const eps = (t: Tx) => trade(t) ? 1e-6 : 0.005
  const group = (tx: Tx[]) => {
    const m = new Map<string, Tx[]>()
    for (const t of tx) { const k = `${day(t.date)}|${t.type}|${t.symbol ?? ''}|${t.currency ?? ''}`; m.set(k, [...(m.get(k) ?? []), t]) }
    return m
  }
  // Pokrycie liczymy na wystąpienie (dzień, typ, papier, waluta, kwota/ilość ze znakiem), nie na sumę dnia:
  // większa wpłata w pliku nie „przykrywa” dwóch mniejszych starych wpisów (#8, weryfikacja po wdrożeniu).
  const have = group(l.tx)
  const uncovered: XtbReplaceRisk['uncovered'] = []
  let ambiguous = 0
  for (const [k, olds] of group(old)) {
    const [date, type, symbol] = k.split('|')
    const pool = [...(have.get(k) ?? [])]
    const left: Tx[] = []
    for (const o of olds) {
      const i = pool.findIndex(n => Math.abs(val(n) - val(o)) < eps(o))
      if (i >= 0) pool.splice(i, 1); else left.push(o)
    }
    if (!left.length) continue
    const sum = (xs: Tx[]) => xs.reduce((a, t) => a + val(t), 0)
    // te same papiery/kwoty inaczej pogrupowane (np. częściowe wykonania): suma reszty się zgadza – pokrycie niejednoznaczne, ale nie brak
    if (pool.length && Math.abs(sum(left) - sum(pool)) < eps(left[0])) { ambiguous += left.length; continue }
    for (const o of left) uncovered.push(trade(o) ? { date, type, symbol, quantity: +o.quantity.toFixed(6) } : { date, type, symbol, amount: +o.amount.toFixed(2) })
  }
  const asOfDay = day(l.asOf)
  // także wpisy z dnia raportu, ale po jego godzinie (gdy plik podaje chwilę raportu)
  const after = old.filter(t => day(t.date) > asOfDay || (l.asOfKnown && t.date.length > 10 && l.asOf.length > 10 && day(t.date) === asOfDay && Date.parse(t.date) > Date.parse(l.asOf)))
  if (old.length || rawCount) {
    if (!l.tx.length) reasons.push('plik nie zawiera żadnych operacji')
    if (r.cashDiff === null) reasons.push('brak salda kontrolnego (wiersz Total) – nie da się sprawdzić kompletności')
    else if (Math.abs(r.cashDiff) >= 0.01) reasons.push(`saldo gotówki z pliku różni się od raportu XTB o ${r.cashDiff}`)
    if (r.diffs.length) reasons.push(`liczba papierów nie zgadza się z raportem (${r.diffs.map(d => d.symbol).join(', ')})`)
    if (l.positionsChecked === false) reasons.push('brak arkusza otwartych pozycji – liczby papierów nie da się sprawdzić')
    if (uncovered.length) reasons.push(`${uncovered.length} dotychczasowych wpisów (operacje lub przepływy gotówki) nie ma w pliku`)
    if (after.length) reasons.push(`${after.length} dotychczasowych wpisów jest późniejszych niż raport w pliku (${l.asOfKnown ? l.asOf.slice(0, 16).replace('T', ' ') : asOfDay})`)
    const o = range(old), f = range(l.tx)
    if (o && f && o[0] < f[0]) reasons.push(`plik zaczyna się ${f[0]}, a dotychczasowa historia ${o[0]}`)
  }
  return { oldCount: old.length, rawCount, oldRange: range(old), fileRange: range(l.tx), uncovered, ambiguous, reasons }
}
