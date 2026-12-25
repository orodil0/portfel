/** Rozpoznawanie tej samej operacji zapisanej wcześniej inaczej: z inną godziną (#52) albo z pliku według własnego mapowania. */
import type { Tx } from '../core/types'
import { warsawWall } from '../core/bookDay'

/** Treść operacji bez daty – do rozpoznania tej samej operacji zapisanej z inną godziną (#52). */
export const contentKey = (t: Pick<Tx, 'account' | 'type' | 'symbol' | 'quantity' | 'price' | 'amount' | 'currency' | 'fee'>) => [t.account, t.type, t.symbol ?? '', t.quantity, t.price, t.amount, t.currency, t.fee].join('|')
/** Największa różnica między czasem polskim a dowolną strefą świata; strefy różnią się o wielokrotność kwadransa. */
const ZONE_SPAN_MS = 14 * 3_600_000, QUARTER_MS = 900_000
/** Starszy wpis z pliku tekstowego (sprzed reguły czasu polskiego): jego godzina mogła zależeć od strefy urządzenia, na którym go zaimportowano. */
export const zoneUnsure = (t: Tx) => t.source === 'csv' && t.clock !== 'pl'
/** Czy `t` może być tym samym wierszem zapisanym w innej strefie: różnica godzin do 14 h, wielokrotność kwadransa. */
export const zoneShift = (t: Tx, date: string) => { const d = Math.abs(Date.parse(t.date) - Date.parse(date)); return d > 0 && d <= ZONE_SPAN_MS && d % QUARTER_MS === 0 }

/** Wpis z pliku według szablonu aplikacji albo własnego mapowania: identyfikator jest skrótem treści wiersza. */
export const fromOwnFile = (t: Tx) => t.source === 'csv' && /^csv2?:/.test(t.extId ?? '')
/** Wpis z pliku domu maklerskiego (nie ręczny, nie z bilansu i nie z CSV). */
export const fromHouseFile = (t: Tx) => t.source !== 'csv' && t.source !== 'manual' && t.source !== 'opening'
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
/** Ta sama treść operacji: dzień (czasu polskiego), typ, walor, ilość, kwota lub cena, waluta. */
export const sameContent = (a: Pick<Tx, 'date' | 'type' | 'symbol' | 'quantity' | 'price' | 'amount' | 'currency'>, b: Pick<Tx, 'date' | 'type' | 'symbol' | 'quantity' | 'price' | 'amount' | 'currency'>) =>
  warsawWall(a.date).slice(0, 10) === warsawWall(b.date).slice(0, 10) && a.type === b.type && (a.symbol ?? '').trim().toUpperCase() === (b.symbol ?? '').trim().toUpperCase() && a.currency === b.currency
  && near(a.quantity, b.quantity) && ((!!a.amount || !!b.amount) && near(a.amount, b.amount) || (!!a.price || !!b.price) && near(a.price, b.price))
