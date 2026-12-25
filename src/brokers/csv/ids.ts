/** Rozpoznawanie tych samych wierszy CSV: identyfikatory i wpisy zapisane z inną godziną. */
import type { Tx } from '../../core/types'
import type { CsvRow } from '../../core/parsers/csv'
import { hash } from '../store'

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
/** Treść operacji bez daty – do rozpoznania tej samej operacji zapisanej z inną godziną (#52). */
export const contentKey = (t: Pick<Tx, 'account' | 'type' | 'symbol' | 'quantity' | 'price' | 'amount' | 'currency' | 'fee'>) => [t.account, t.type, t.symbol ?? '', t.quantity, t.price, t.amount, t.currency, t.fee].join('|')
/** Największa różnica między czasem polskim a dowolną strefą świata; strefy różnią się o wielokrotność kwadransa. */
const ZONE_SPAN_MS = 14 * 3_600_000, QUARTER_MS = 900_000
/** Starszy wpis CSV (sprzed reguły czasu polskiego): jego godzina mogła zależeć od strefy urządzenia, na którym go zaimportowano. */
export const zoneUnsure = (t: Tx) => t.source === 'csv' && t.clock !== 'pl'
/** Czy `t` może być tym samym wierszem zapisanym w innej strefie: różnica godzin do 14 h, wielokrotność kwadransa. */
export const zoneShift = (t: Tx, date: string) => { const d = Math.abs(Date.parse(t.date) - Date.parse(date)); return d > 0 && d <= ZONE_SPAN_MS && d % QUARTER_MS === 0 }
