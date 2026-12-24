import type { Tx, TxType } from '../types'
import { TX_TYPES } from '../types'
import { oppositeSign, txProblems } from '../validate'
import { warsawInstant } from '../bookDay'

export const TEMPLATE_COLS = ['data', 'broker', 'rachunek', 'typ', 'symbol', 'ilosc', 'cena', 'waluta', 'prowizja', 'kwota', 'isin', 'nazwa', 'notatka']
export const TEMPLATE = TEMPLATE_COLS.join(';') + '\n' +
  '2026-03-10 10:15;mBank;12345678;BUY;PZU;100;61,20;PLN;19,00;;PLPZU0000011;PZU;\n' +
  '2026-11-05;mBank;12345678;SELL;PZU;40;66,10;PLN;7,90;;;;\n' +
  '2026-06-20;mBank;12345678;DIVIDEND;IUSA;;;EUR;;12,40;;;dywidenda brutto\n' +
  '2026-06-20;mBank;12345678;WHT;IUSA;;;EUR;;-1,86;;;podatek u źródła\n'

const ALIAS: Record<string, TxType> = { KUPNO: 'BUY', K: 'BUY', SPRZEDAZ: 'SELL', 'SPRZEDAŻ': 'SELL', S: 'SELL', DYWIDENDA: 'DIVIDEND',
  PODATEK: 'WHT', OPLATA: 'FEE', 'OPŁATA': 'FEE', ODSETKI: 'INTEREST', WPLATA: 'DEPOSIT', 'WPŁATA': 'DEPOSIT', WYPLATA: 'WITHDRAWAL', 'WYPŁATA': 'WITHDRAWAL', PODZIAL: 'SPLIT', 'PODZIAŁ': 'SPLIT' }

/** Puste pole = 0 (kolumna nie dotyczy typu operacji); cokolwiek innego musi być liczbą w całości. */
const num = (s: string | undefined, field: string) => {
  if (!s || !s.trim()) return 0
  const t = s.replace(/[\u00a0\u202f ]/g, '').replace(',', '.')
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) throw new Error(`pole „${field}” nie jest liczbą: '${s}'`)
  return parseFloat(t)
}

/**
 * Data z pliku bez oznaczenia strefy to czas polski (Europe/Warsaw) – tak samo na każdym urządzeniu (#52).
 * Brak godziny = 12:00. Godzina, której w Polsce nie ma (noc zmiany czasu na letni), jest błędem wiersza;
 * godzina powtórzona jesienią jest brana jako pierwsze wystąpienie.
 * `device` – ta sama data odczytana w strefie urządzenia (reguła sprzed zmiany), gdy daje inną chwilę: służy tylko
 * do rozpoznania operacji zaimportowanych wcześniej na tym urządzeniu, nigdy do zapisu.
 */
function parseDate(s: string): { date: string; device?: string } {
  s = s.trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
  let p: number[] | null = m ? [+m[1], +m[2], +m[3], +(m[4] ?? 12), +(m[5] ?? 0), +(m[6] ?? 0)] : null
  if (!p) {
    m = /^(\d{2})\.(\d{2})\.(\d{4})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
    if (m) p = [+m[3], +m[2], +m[1], +(m[4] ?? 12), +(m[5] ?? 0), +(m[6] ?? 0)]
  }
  if (!p) throw new Error(`nieznany format daty: '${s}'`)
  const date = warsawInstant(p[0], p[1], p[2], p[3], p[4], p[5])
  // 30 lutego albo godzina 25 nie istnieją; 02:30 w noc przejścia na czas letni też nie
  if (!date) throw new Error(`data nie istnieje${p[1] === 3 && p[3] === 2 ? ' (tej nocy zegary w Polsce przechodzą z 2:00 na 3:00)' : ''}: '${s}'`)
  const d = new Date(p[0], p[1] - 1, p[2], p[3], p[4], p[5])
  const sameWall = d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2] && d.getHours() === p[3] && d.getMinutes() === p[4]
  const device = sameWall ? d.toISOString() : undefined
  return device && device !== date ? { date, device } : { date }
}

function splitLine(line: string, d: string): string[] {
  const out: string[] = []; let cur = '', q = false
  for (const ch of line) {
    if (ch === '"') q = !q
    else if (ch === d && !q) { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

/** Plik tekstowy bez kolumn szablonu: układ nieznany – ekran importu proponuje ręczne mapowanie (src/mapping). */
export class UnknownCsvLayout extends Error {}
/** 05: wadliwe wiersze pliku – ekran importu pokazuje je po jednym, z działaniem „Wybierz poprawiony plik”. */
export class CsvRowErrors extends Error { constructor(public rows: string[], message: string) { super(message) } }

export interface CsvRow extends Omit<Tx, 'account' | 'source'> { broker: string; number: string
  /** A01: kwota z pliku, gdy wpłata albo wypłata miała znak przeciwny do typu i została zapisana ze znakiem typu. */
  signFixed?: number
  /** #52: data odczytana w strefie urządzenia (stara reguła), gdy różni się od czasu polskiego – tylko do rozpoznania wcześniejszych importów. */
  dateDevice?: string }

export function parseCsv(text: string): CsvRow[] {
  text = text.replace(/^﻿/, '')
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  const d = (lines[0].match(/;/g)?.length ?? 0) >= (lines[0].match(/,/g)?.length ?? 0) ? ';' : ','
  const head = splitLine(lines[0], d).map(h => h.trim().toLowerCase())
  const miss = ['data', 'rachunek', 'typ', 'waluta'].filter(c => !head.includes(c))
  if (miss.length) throw new UnknownCsvLayout(`Brak kolumn w CSV: ${miss.join(', ')}. Użyj szablonu.`)
  // Jedna wadliwa operacja zatrzymuje cały plik – z listą wierszy do poprawienia (nic nie jest zapisywane częściowo).
  const errors: string[] = []
  const rows = lines.slice(1).flatMap((l, i): CsvRow[] => {
    const v = Object.fromEntries(splitLine(l, d).map((x, j) => [head[j], x.trim()]))
    try {
      let t = (v.typ ?? '').toUpperCase() as TxType
      t = ALIAS[t] ?? t
      if (!TX_TYPES.includes(t)) throw new Error(`nieznany typ '${v.typ}'`)
      if (!v.rachunek) throw new Error('brak rachunku')
      const when = parseDate(v.data ?? '')
      const row: CsvRow = { broker: v.broker || 'Inny', number: v.rachunek, date: when.date, type: t, symbol: v.symbol || undefined,
        name: v.nazwa || v.symbol || undefined, isin: v.isin || undefined, quantity: num(v.ilosc, 'ilosc'), price: num(v.cena, 'cena'),
        currency: (v.waluta ?? '').toUpperCase(), fee: num(v.prowizja, 'prowizja'), amount: num(v.kwota, 'kwota'), note: v.notatka || undefined }
      if ((t === 'BUY' || t === 'SELL') && !(v.cena ?? '').trim()) throw new Error('kupno/sprzedaż bez ceny (wpisz 0, jeśli papier otrzymano bez zapłaty)')
      if (t === 'SPLIT' && !(v.ilosc ?? '').trim()) throw new Error('podział bez przelicznika (kolumna ilosc: ile nowych akcji za 1 starą)')
      if (t !== 'BUY' && t !== 'SELL' && t !== 'SPLIT' && !(v.kwota ?? '').trim()) throw new Error('brak kwoty')
      // A01: pliki z kwotami bez znaku są częste, a typ jest jawną kolumną – wpłacie i wypłacie nadajemy znak typu (z ostrzeżeniem w rejestrze)
      if ((t === 'DEPOSIT' || t === 'WITHDRAWAL') && oppositeSign(row)) { row.signFixed = row.amount; row.amount = -row.amount }
      const probs = txProblems(row as unknown as Record<string, unknown>)
      if (probs.length) throw new Error(probs.join(', '))
      if (when.device) row.dateDevice = when.device
      return [row]
    } catch (e: any) { errors.push(`wiersz ${i + 2}: ${e.message}`); return [] }
  })
  if (errors.length) throw new CsvRowErrors(errors, `Plik nie został zaimportowany – popraw ${errors.length === 1 ? 'wiersz' : `${errors.length} wierszy`}: ${errors.slice(0, 8).join('; ')}${errors.length > 8 ? ` (i ${errors.length - 8} więcej)` : ''}.`)
  return rows
}
