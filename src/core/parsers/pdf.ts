import type { Snapshot, SnapshotPos } from '../types'
import { AMOUNT, plNum, splitQtyPrice } from '../num'

/** Raporty PDF zawierają PESEL i nr dowodu – parsery ich nie czytają i nigdzie nie zapisują. */

const PKO_LINE = new RegExp(`^(\\S+)\\s+([\\d ,]+?)\\s+([A-Z]{3})\\s+(${AMOUNT})\\s+\\3(?:\\s+(${AMOUNT})\\s+PLN)?$`)
const MB_LINE = new RegExp(`^(.+?)\\s+([A-Z]{3}-[A-Z]+)\\s+([\\d ,()]+?)\\s+([A-Z]{3})\\s+(${AMOUNT})\\s+([A-Z]{3})$`)
const FX_GUESS: Record<string, number> = { PLN: 1, EUR: 4.3, USD: 4.0, GBP: 5.0, CHF: 4.6 }

export const detectPko = (t: string) => t.includes('INSTRUMENTY FINANSOWE RAPORT') && t.includes('Rachunek inwestycyjny')
export const detectMbank = (t: string) => t.includes('eMAKLER - Portfel')

export function parsePko(text: string): Snapshot {
  const number = /Rachunek inwestycyjny:\s*(\d+)/.exec(text)![1]
  const asOf = /Stan na:\s*([\d-]+) ([\d:]+)/.exec(text)!
  const lines = text.split('\n').map(l => l.trim())
  const positions: SnapshotPos[] = []
  let section: string | undefined
  lines.forEach((l, i) => {
    if (l.startsWith('Rynek kasowy')) section = 'Rynek kasowy'
    else if (l.startsWith('Rynek terminowy')) section = 'Rynek terminowy'
    else if (l.startsWith('Obligacje')) section = l
    const m = PKO_LINE.exec(l)
    if (!m || !section) return
    const valCcy = plNum(m[4])
    const valPln = m[5] ? plNum(m[5]) : valCcy
    const { qty, price } = splitQtyPrice(m[2].split(/\s+/), valCcy)
    const p: SnapshotPos = { symbol: m[1], name: m[1], quantity: qty, price, currency: m[3], value: valPln,
      valueCurrency: 'PLN', cost: null, section }
    for (const n of lines.slice(i + 1, i + 6)) {
      if (PKO_LINE.test(n)) break
      const isin = /(?:ISIN|Kod Isin):\s*([A-Z]{2}[A-Z0-9]{10})/.exec(n); if (isin) p.isin = isin[1]
      const ex = /Giełda:\s*(\S+)/.exec(n); if (ex) p.exchange = ex[1]
      const k = new RegExp(`Koszt nabycia:\\s*(${AMOUNT})\\s*PLN`).exec(n); if (k) p.cost = plNum(k[1])
      const w = /Data wykupu:\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(n); if (w) p.maturity = `${w[3]}-${w[2]}-${w[1]}`
    }
    if (section.startsWith('Obligacje')) p.category = 'Obligacje skarbowe'
    positions.push(p)
  })
  return { account: `PKO|${number}`, broker: 'PKO', number, asOf: new Date(`${asOf[1]}T${asOf[2]}`).toISOString(), positions }
}

export function parseMbank(text: string): Snapshot {
  const number = /Nr rachunku BM\s*-\s*(\d+)/.exec(text)![1]
  const d = /Data\s*-\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(text)!
  const positions: SnapshotPos[] = []
  for (const raw of text.split('\n')) {
    const m = MB_LINE.exec(raw.trim())
    if (!m) continue
    const val = plNum(m[5])
    const { qty, price } = splitQtyPrice(m[3].replace(/\([^)]*\)/g, ' ').trim().split(/\s+/), val, FX_GUESS[m[4]] ?? 1)
    const name = m[1].trim()
    positions.push({ symbol: name.split(' ')[0], name, quantity: qty, price, currency: m[4], value: val, valueCurrency: m[6],
      cost: null, exchange: m[2], category: name.endsWith(' ETF') || name.startsWith('ETF') ? 'ETF' : undefined })
  }
  return { account: `mBank|${number}`, broker: 'mBank', number, asOf: new Date(`${d[3]}-${d[2]}-${d[1]}T12:00:00`).toISOString(), positions }
}

/** Składa tekst strony z pozycji elementów pdf.js (grupowanie po współrzędnej Y). */
export function linesFromItems(items: { str: string; transform: number[] }[]): string {
  const rows = new Map<number, { x: number; s: string }[]>()
  for (const it of items) {
    if (!it.str.trim()) continue
    const y = Math.round(it.transform[5])
    const key = [...rows.keys()].find(k => Math.abs(k - y) <= 2) ?? y
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key)!.push({ x: it.transform[4], s: it.str.trim() })
  }
  return [...rows.entries()].sort((a, b) => b[0] - a[0])
    .map(([, r]) => r.sort((a, b) => a.x - b.x).map(c => c.s).join(' ')).join('\n')
}
