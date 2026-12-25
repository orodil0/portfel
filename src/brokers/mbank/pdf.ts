import type { Snapshot, SnapshotPos } from '../../core/types'
import { AMOUNT, plNum, splitQtyPrice } from '../../core/num'

/** Raport portfela eMakler (PDF). Raport zawiera PESEL i nr dowodu – parser ich nie czyta i nigdzie nie zapisuje. */

const MB_LINE = new RegExp(`^(.+?)\\s+([A-Z]{3}-[A-Z]+)\\s+([\\d ,()]+?)\\s+([A-Z]{3})\\s+(${AMOUNT})\\s+([A-Z]{3})$`)
const FX_GUESS: Record<string, number> = { PLN: 1, EUR: 4.3, USD: 4.0, GBP: 5.0, CHF: 4.6 }

export const detectMbank = (t: string) => t.includes('eMAKLER - Portfel')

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
