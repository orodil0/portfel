import type { ImportProblem, Snapshot, SnapshotPos, Valuation } from '../../core/types'
import { AMOUNT, plNum, splitQtyPrice } from '../../core/num'

/** PKO BP Supermakler – wydruki PDF z serwisu:
 *  „Wycena na dzień” (pozycje + środki) i „Raport wyceny portfela” (dzienna wycena rachunku za okres).
 *  Wydruki zawierają dane osobowe – parser czyta tylko numer rachunku, daty i kwoty. */

export const detectPkoWycena = (t: string) => /WYCENA NA DZIEŃ/.test(t) && t.includes('Rachunek inwestycyjny')
export const detectPkoRaport = (t: string) => /RAPORT WYCENY PORTFELA/.test(t) && t.includes('Rachunek inwestycyjny')

const BOND = /^(OTS|ROR|DOR|TOS|COI|EDO|ROS|ROD)\d{4}$/
const POS = new RegExp(`^(\\S+) ([\\d ]+ ${AMOUNT}) ([A-Z]{3}) (\\d{2})\\.(\\d{2})\\.(\\d{4}) (${AMOUNT}) PLN(?: (${AMOUNT})%)?$`)
const DAY = new RegExp(`^(\\d{2})\\.(\\d{2})\\.(\\d{4}) (${AMOUNT}) PLN (${AMOUNT}) PLN (${AMOUNT}) PLN (${AMOUNT}) PLN$`)
const ymd = (d: string, m: string, y: string) => `${y}-${m}-${d}`
const header = (t: string) => ({
  number: /Rachunek inwestycyjny:\s*(\d+)/.exec(t)?.[1] ?? '',
  stamp: /Stan na:\s*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(t),
})
/** Linie z numerem strony, żeby problem dało się odszukać w PDF. */
function paged(t: string) {
  let page = 1
  return t.split('\n').map(l => l.trim()).map(l => { const r = { page, l }; if (/^Strona \d+ \/ \d+$/.test(l)) page++; return r })
}

export interface PkoWycena { snapshot: Snapshot; reportedTotal: number | null; problems: ImportProblem[] }

export function parsePkoWycena(text: string): PkoWycena {
  const { number, stamp } = header(text)
  const day = /WYCENA NA DZIEŃ\s*:\s*(\d{4}-\d{2}-\d{2})/.exec(text)?.[1]
  const asOf = stamp ? new Date(`${stamp[1]}T${stamp[2]}`).toISOString() : new Date(`${day}T17:00:00`).toISOString()
  const cashM = new RegExp(`Środki finansowe sumaryczne \\[PLN\\]:\\s*(${AMOUNT})`).exec(text)
  const instrM = new RegExp(`Instrumenty finansowe \\[PLN\\]:\\s*(${AMOUNT})`).exec(text)
  const positions: SnapshotPos[] = [], problems: ImportProblem[] = []
  let inTable = false
  for (const { page, l } of paged(text)) {
    if (l.startsWith('Instrument finansowy Ilość')) { inTable = true; continue }
    if (!inTable || !l || l === '(PLN)' || /^Strona \d/.test(l)) continue
    if (l.startsWith('Razem')) { inTable = false; continue }
    const m = POS.exec(l)
    if (!m) { problems.push({ where: `strona ${page}, tabela instrumentów`, raw: l, reason: 'nie rozpoznano wiersza pozycji – nie zaimportowano', level: 'error' }); continue }
    const value = plNum(m[7])
    const { qty, price } = splitQtyPrice(m[2].split(' '), value)
    const symbol = m[1]
    positions.push({ symbol, name: symbol, quantity: qty, price, currency: m[3], value, valueCurrency: 'PLN', cost: null,
      category: BOND.test(symbol) ? 'Obligacje skarbowe' : undefined, section: `kurs z ${ymd(m[4], m[5], m[6])}` })
  }
  const sum = positions.reduce((s, p) => s + p.value, 0)
  const reportedTotal = instrM ? plNum(instrM[1]) : null
  if (reportedTotal !== null && Math.abs(sum - reportedTotal) > 0.05)
    problems.push({ where: 'sekcja „Wycena instrumentów finansowych”', raw: `suma pozycji ${sum.toFixed(2)} vs raport ${reportedTotal.toFixed(2)}`, amount: +(sum - reportedTotal).toFixed(2), currency: 'PLN',
      reason: 'suma wczytanych pozycji różni się od wartości z raportu – część wierszy nie została rozpoznana', level: 'mismatch' })
  return { snapshot: { account: `PKO|${number}`, broker: 'PKO', number, asOf, positions, cash: cashM ? plNum(cashM[1]) : undefined }, reportedTotal, problems }
}

export interface PkoRaport { number: string; from: string; to: string; days: Valuation[]; problems: ImportProblem[] }

export function parsePkoRaport(text: string): PkoRaport {
  const { number } = header(text)
  const r = /Data start:\s*(\d{2})\.(\d{2})\.(\d{4})\s+Data stop:\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(text)
  const from = r ? ymd(r[1], r[2], r[3]) : '', to = r ? ymd(r[4], r[5], r[6]) : ''
  const days: Valuation[] = [], problems: ImportProblem[] = []
  for (const { page, l } of paged(text)) {
    if (!/^\d{2}\.\d{2}\.\d{4} /.test(l) || l.startsWith('Data')) continue
    const m = DAY.exec(l)
    if (!m) { problems.push({ where: `strona ${page}`, raw: l, reason: 'nie rozpoznano wiersza wyceny dziennej', level: 'error' }); continue }
    const v: Valuation = { account: `PKO|${number}`, date: ymd(m[1], m[2], m[3]), cash: plNum(m[4]), instruments: plNum(m[5]), foreign: plNum(m[6]), total: plNum(m[7]), source: 'PKO raport wyceny' }
    if (Math.abs(v.cash + v.instruments + v.foreign - v.total) > 0.02)
      problems.push({ where: `strona ${page}`, date: v.date, raw: l, amount: v.total, currency: 'PLN', reason: 'składniki wyceny nie sumują się do wyceny całkowitej', level: 'warning' })
    days.push(v)
  }
  return { number, from, to, days, problems }
}
