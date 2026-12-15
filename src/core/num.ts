export const AMOUNT = String.raw`-?\d{1,3}(?: \d{3})*(?:,\d+)?`
const AMOUNT_RE = new RegExp(`^${AMOUNT}$`)
const QTY_RE = /^\d{1,3}(?: \d{3})*$/

/** '28 472,60' -> 28472.6 */
export function plNum(s: string): number {
  return parseFloat(s.replace(/ /g, '').replace(/ /g, '').replace(',', '.'))
}

/**
 * PDF-y używają spacji jako separatora tysięcy, więc '1 200 10,43' jest niejednoznaczne.
 * Wybieramy podział na ilość i kurs, dla którego ilość*kurs*fx ≈ wartość.
 */
export function splitQtyPrice(tokens: string[], value: number, fxGuess = 1): { qty: number; price: number; fx: number } {
  let best: { err: number; qty: number; price: number; fx: number } | null = null
  for (let ps = 1; ps < tokens.length; ps++) {
    const priceS = tokens.slice(ps).join(' ')
    if (!AMOUNT_RE.test(priceS)) continue
    for (let qe = 1; qe <= ps; qe++) {
      const qtyS = tokens.slice(0, qe).join(' ')
      if (!QTY_RE.test(qtyS)) continue
      const qty = plNum(qtyS), price = plNum(priceS)
      if (!qty || !price) continue
      const fx = value / (qty * price)
      const err = Math.abs(fx - fxGuess) / fxGuess
      if (!best || err < best.err) best = { err, qty, price, fx }
    }
  }
  if (!best) throw new Error(`Nie umiem rozdzielić ilości i kursu: ${tokens.join(' ')}`)
  return best
}

export const iso = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString())
export const ymd = (d: Date | string) => iso(d).slice(0, 10)
export const round2 = (x: number) => Math.round(x * 100) / 100
