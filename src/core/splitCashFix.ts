import { splitCashFields, txProblems } from './validate'
import type { Tx, TxType } from './types'
import { localDay } from './day'

/**
 * #107 B: stary wpis „Podział” z kwotą, ceną albo prowizją rozdzielamy na czysty podział i – jeśli użytkownik to potwierdzi –
 * osobną operację pieniężną. Niczego nie zgadujemy: typ i kwotę operacji podaje użytkownik, a pierwotne wartości zostają w notatce podziału.
 */
export const SPLIT_CASH_TYPES: TxType[] = ['WITHDRAWAL', 'DEPOSIT', 'DIVIDEND', 'INTEREST', 'FEE', 'WHT']
/** null = to nie była operacja pieniężna: samo wyzerowanie pól podziału. */
export interface SplitCashChoice { type: TxType | null; amount: number }
export interface SplitCashPlan { id: number; changes: Partial<Tx>; add: Tx | null }

/** Identyfikator operacji wydzielonej z podziału – ten sam podział nie da się rozdzielić drugi raz (także po ponownym imporcie pliku). */
export const splitCashId = (t: Tx) => `splitcash:${t.extId ?? `id${t.id}`}`
const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Plan rozdzielenia dla wpisu Z BAZY (nie z modelu po korektach). Rzuca błąd z opisem, gdy wpis albo wybór są niepoprawne. */
export function splitCashPlan(t: Tx, choice: SplitCashChoice, today = localDay()): SplitCashPlan {
  const fields = splitCashFields(t as unknown as Record<string, unknown>)
  if (t.id === undefined || !fields.length) throw new Error('Ten podział nie ma już kwoty, ceny ani prowizji – nie ma czego rozdzielać.')
  const original = `pierwotny zapis: ${fields.map(f => `${f.label} ${n2(f.value)} ${t.currency}`).join(', ')}`
  const changes: Partial<Tx> = { amount: 0, price: 0, fee: 0,
    note: [t.note, `${original}; rozdzielono ${today}${choice.type ? '' : ' – potwierdzone: bez operacji pieniężnej'}`].filter(Boolean).join(' · ') }
  if (choice.type === null) return { id: t.id, changes, add: null }
  if (!SPLIT_CASH_TYPES.includes(choice.type)) throw new Error('Wybierz rodzaj operacji pieniężnej.')
  if (!Number.isFinite(choice.amount) || choice.amount === 0) throw new Error('Podaj kwotę operacji (różną od zera).')
  const add: Tx = { account: t.account, date: t.date, type: choice.type, symbol: t.symbol, name: t.name, isin: t.isin, quantity: 0, price: 0, fee: 0, amount: choice.amount,
    currency: t.currency, source: 'manual', extId: splitCashId(t), note: `wydzielone z podziału ${t.symbol ?? ''} z ${t.date.slice(0, 10)} (${original})`.replace(/\s+/g, ' ') }
  const probs = txProblems(add as unknown as Record<string, unknown>)
  if (probs.length) throw new Error(`Nie da się zapisać operacji: ${probs.join(', ')}.`)
  return { id: t.id, changes, add }
}
