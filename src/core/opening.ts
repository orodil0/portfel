/**
 * Bilans otwarcia z raportu brokera (audyt #3 A i #19 A).
 *
 * Bilans uzgadniamy NA CHWILĘ RAPORTU: dla każdego papieru brakująca ilość = ilość w raporcie − ilość z historii do daty raportu,
 * dla gotówki korekta = środki w raporcie − gotówka z historii do daty raportu. Wpisy bilansu (source 'opening') mają stałe extId,
 * więc ponowne uzgodnienie aktualizuje je zamiast dopisywać. Po imporcie prawdziwej historii bilans maleje do zera i znika –
 * nic się nie podwaja. Operacje po dacie raportu (np. sprzedaż) nie odtwarzają papierów.
 * Brak salda w raporcie (cash undefined) nie oznacza zera – wtedy gotówki nie korygujemy.
 */
import type { Snapshot, Tx } from './types'

const EPS = 1e-9
export const openingId = (account: string, symbol: string | null) => `opening:${account}:${symbol ?? 'gotówka'}`
const isOpening = (t: Tx) => t.source === 'opening'

/** Stan z historii (bez wpisów bilansu) na chwilę raportu: ilości papierów i gotówka w PLN. */
export function ledgerAt(tx: Tx[], account: string, asOf: string) {
  const qty = new Map<string, number>()
  let cash = 0
  for (const t of tx) {
    if (t.account !== account || isOpening(t) || t.date > asOf) continue
    if (t.type === 'BUY') { qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + t.quantity); if (t.currency === 'PLN') cash -= t.quantity * t.price + t.fee }
    else if (t.type === 'SELL') { qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) - t.quantity); if (t.currency === 'PLN') cash += t.quantity * t.price - t.fee }
    else if (t.currency === 'PLN') cash += t.amount
  }
  return { qty, cash }
}

export interface OpeningChanges { add: Tx[]; update: { id: number; changes: Partial<Tx> }[]; remove: number[] }

/**
 * Co trzeba zmienić w bilansie otwarcia rachunku, żeby historia + bilans dawały stan z raportu na chwilę raportu.
 * @param create false – tylko aktualizuj istniejący bilans (nie twórz nowego, gdy go nie ma).
 */
export function openingChanges(s: Snapshot, tx: Tx[], create: boolean): OpeningChanges {
  const mine = tx.filter(t => t.account === s.account && isOpening(t))
  const out: OpeningChanges = { add: [], update: [], remove: [] }
  if (!create && mine.length === 0) return out
  const { qty, cash } = ledgerAt(tx, s.account, s.asOf)

  // pożądany stan: papiery
  const want = new Map<string, { q: number; v: number; cost: number | null; c: string }>()
  for (const p of s.positions) {
    const a = want.get(p.symbol) ?? { q: 0, v: 0, cost: 0, c: p.valueCurrency }
    a.q += p.quantity; a.v += p.value; a.cost = a.cost === null || p.cost === null ? null : a.cost + p.cost
    want.set(p.symbol, a)
  }
  const used = new Set<number>()
  for (const [symbol, a] of want) {
    const need = a.q - (qty.get(symbol) ?? 0)
    const olds = mine.filter(t => t.type === 'BUY' && t.symbol === symbol)
    const [keep, ...dups] = olds
    dups.forEach(t => out.remove.push(t.id!)) // podwójne kliknięcie ze starszej wersji
    for (const t of olds) used.add(t.id!)
    if (need <= EPS) { if (keep) out.remove.push(keep.id!); continue }
    if (keep) {
      const ch: Partial<Tx> = {}
      if (Math.abs(keep.quantity - need) > EPS) ch.quantity = need
      if (keep.extId !== openingId(s.account, symbol)) ch.extId = openingId(s.account, symbol)
      if (Object.keys(ch).length) out.update.push({ id: keep.id!, changes: ch }) // cenę i datę mógł poprawić użytkownik – zostają
    } else out.add.push({ account: s.account, date: s.asOf, type: 'BUY', symbol, name: symbol, quantity: need, price: (a.cost ?? a.v) / a.q,
      currency: a.c, fee: 0, amount: 0, source: 'opening', extId: openingId(s.account, symbol),
      note: a.cost === null ? 'bilans otwarcia z raportu – KOSZT = WYCENA, popraw cenę i datę zakupu' : 'bilans otwarcia z raportu' })
  }
  // papiery bilansu, których nie ma już w raporcie
  for (const t of mine) if (t.type === 'BUY' && !used.has(t.id!)) out.remove.push(t.id!)

  // gotówka
  const cashOld = mine.filter(t => t.type !== 'BUY')
  const [ck, ...cdups] = cashOld
  cdups.forEach(t => out.remove.push(t.id!))
  const adj = s.cash === undefined ? null : Math.round((s.cash - cash) * 100) / 100
  if (adj === null) { if (ck) out.remove.push(ck.id!) } // nieznane saldo – nie zgadujemy
  else if (Math.abs(adj) < 0.005) { if (ck) out.remove.push(ck.id!) }
  else {
    const type = adj > 0 ? 'DEPOSIT' : 'WITHDRAWAL'
    if (ck) { if (Math.abs(ck.amount - adj) >= 0.005 || ck.type !== type) out.update.push({ id: ck.id!, changes: { amount: adj, type } }) }
    else out.add.push({ account: s.account, date: s.asOf, type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: adj, source: 'opening',
      extId: openingId(s.account, null), note: `bilans otwarcia – wolne środki z raportu (${s.cash!.toFixed(2)} zł)` })
  }
  return out
}

/** Rachunek z raportem, bez bilansu i bez zaimportowanej historii transakcji – pierwsza operacja na nim tworzy bilans automatycznie,
 *  żeby wartość nie spadała skokowo (wcześniej był liczony wprost z raportu). */
export function needsAutoOpening(s: Snapshot, tx: Tx[]) {
  const mine = tx.filter(t => t.account === s.account)
  return mine.length > 0 && !mine.some(isOpening) && !mine.some(t => (t.type === 'BUY' || t.type === 'SELL') && t.source !== 'manual')
}
