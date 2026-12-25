/** Rozpoznawanie tych samych wierszy CSV: identyfikatory i wpisy zapisane z inną godziną. */
import type { CsvRow } from '../../core/parsers/csv'
import { hash } from '../hash'

/** Identyfikatory wierszy CSV na rachunkach docelowych: skrót treści z rachunkiem i licznik wystąpień identycznych wierszy (#2 A). */
export function csvIds(rows: CsvRow[], target: (key: string) => string): { account: string; k: number; extId: string; legacy: string; deviceId?: string; deviceLegacy?: string }[] {
  const seen = new Map<string, number>(), seenDev = new Map<string, number>()
  return rows.map(r => {
    const account = target(`${r.broker}|${r.number}`)
    const base = hash([account, r.date, r.type, r.symbol, r.quantity, r.price, r.amount, r.currency, r.fee].join('|'))
    const k = (seen.get(base) ?? 0) + 1
    seen.set(base, k)
    const out = { account, k, extId: `csv2:${base}:${k}`, legacy: 'csv:' + hash([account, r.date, r.type, r.symbol, r.quantity, r.price, r.amount].join('|')) }
    if (!r.dateDevice) return out
    // #52: identyfikatory, jakie ten wiersz dostał przy imporcie sprzed reguły czasu polskiego na tym urządzeniu (data w strefie urządzenia)
    const dev = hash([account, r.dateDevice, r.type, r.symbol, r.quantity, r.price, r.amount, r.currency, r.fee].join('|'))
    const kd = (seenDev.get(dev) ?? 0) + 1
    seenDev.set(dev, kd)
    return { ...out, deviceId: `csv2:${dev}:${kd}`, deviceLegacy: 'csv:' + hash([account, r.dateDevice, r.type, r.symbol, r.quantity, r.price, r.amount].join('|')) }
  })
}
export { contentKey, zoneUnsure, zoneShift } from '../match'
