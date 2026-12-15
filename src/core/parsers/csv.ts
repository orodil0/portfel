import type { Tx, TxType } from '../types'
import { TX_TYPES } from '../types'

export const TEMPLATE_COLS = ['data', 'broker', 'rachunek', 'typ', 'symbol', 'ilosc', 'cena', 'waluta', 'prowizja', 'kwota', 'isin', 'nazwa', 'notatka']
export const TEMPLATE = TEMPLATE_COLS.join(';') + '\n' +
  '2026-03-10 10:15;mBank;12345678;BUY;PZU;100;61,20;PLN;19,00;;PLPZU0000011;PZU;\n' +
  '2026-11-05;mBank;12345678;SELL;PZU;40;66,10;PLN;7,90;;;;\n' +
  '2026-06-20;mBank;12345678;DIVIDEND;IUSA;;;EUR;;12,40;;;dywidenda brutto\n' +
  '2026-06-20;mBank;12345678;WHT;IUSA;;;EUR;;-1,86;;;podatek u źródła\n'

const ALIAS: Record<string, TxType> = { KUPNO: 'BUY', K: 'BUY', SPRZEDAZ: 'SELL', 'SPRZEDAŻ': 'SELL', S: 'SELL', DYWIDENDA: 'DIVIDEND',
  PODATEK: 'WHT', OPLATA: 'FEE', 'OPŁATA': 'FEE', ODSETKI: 'INTEREST', WPLATA: 'DEPOSIT', 'WPŁATA': 'DEPOSIT', WYPLATA: 'WITHDRAWAL', 'WYPŁATA': 'WITHDRAWAL' }

const num = (s?: string) => (!s || !s.trim() ? 0 : parseFloat(s.replace(/[  ]/g, '').replace(',', '.')))

function parseDate(s: string): string {
  s = s.trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 12), +(m[5] ?? 0), +(m[6] ?? 0)).toISOString()
  m = /^(\d{2})\.(\d{2})\.(\d{4})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 12), +(m[5] ?? 0), +(m[6] ?? 0)).toISOString()
  throw new Error(`Nieznany format daty: ${s}`)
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

export interface CsvRow extends Omit<Tx, 'account' | 'source'> { broker: string; number: string }

export function parseCsv(text: string): CsvRow[] {
  text = text.replace(/^﻿/, '')
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  const d = (lines[0].match(/;/g)?.length ?? 0) >= (lines[0].match(/,/g)?.length ?? 0) ? ';' : ','
  const head = splitLine(lines[0], d).map(h => h.trim().toLowerCase())
  const miss = ['data', 'rachunek', 'typ', 'waluta'].filter(c => !head.includes(c))
  if (miss.length) throw new Error(`Brak kolumn w CSV: ${miss.join(', ')}. Użyj szablonu.`)
  return lines.slice(1).map((l, i) => {
    const v = Object.fromEntries(splitLine(l, d).map((x, j) => [head[j], x.trim()]))
    let t = (v.typ ?? '').toUpperCase() as TxType
    t = ALIAS[t] ?? t
    if (!TX_TYPES.includes(t)) throw new Error(`Wiersz ${i + 2}: nieznany typ '${v.typ}'`)
    return { broker: v.broker || 'Inny', number: v.rachunek, date: parseDate(v.data), type: t, symbol: v.symbol || undefined,
      name: v.nazwa || v.symbol || undefined, isin: v.isin || undefined, quantity: num(v.ilosc), price: num(v.cena),
      currency: v.waluta.toUpperCase(), fee: num(v.prowizja), amount: num(v.kwota), note: v.notatka || undefined }
  })
}
