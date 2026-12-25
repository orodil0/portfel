import type { Snapshot, SnapshotPos } from '../../core/types'
import { AMOUNT, plNum, splitQtyPrice } from '../../core/num'

/** Raport instrumentów Supermakler (PDF). Raport zawiera PESEL i nr dowodu – parser ich nie czyta i nigdzie nie zapisuje. */

const PKO_LINE = new RegExp(`^(\\S+)\\s+([\\d ,]+?)\\s+([A-Z]{3})\\s+(${AMOUNT})\\s+\\3(?:\\s+(${AMOUNT})\\s+PLN)?$`)

export const detectPko = (t: string) => t.includes('INSTRUMENTY FINANSOWE RAPORT') && t.includes('Rachunek inwestycyjny')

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
