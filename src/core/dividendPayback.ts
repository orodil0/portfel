/** Zwrot kosztu otwartej pozycji w dywidendach: dywidendy netto otrzymane od zakupu ÷ koszt zakupu tej pozycji. */
import type { CashEv, Holding } from './tax'

export interface Payback {
  /** Dywidendy minus podatek u źródła (zł), od dnia najstarszego zakupu pozostającego w pozycji. */
  net: number
  /** `net` ÷ koszt w %; null, gdy koszt jest nieznany albo zerowy. */
  pct: number | null
}

type Part = Pick<Holding, 'account' | 'symbol' | 'cost' | 'firstLot'> & Pick<Partial<Holding>, 'fromReport'>

/**
 * Liczone osobno dla każdej części wiersza (rachunek + walor): wypłaty i podatek u źródła z symbolem tego waloru na tym rachunku,
 * z dnia najstarszego otwartego zakupu albo późniejsze. Wypłaty sprzed tego zakupu (od akcji już sprzedanych) nie wchodzą.
 * Po częściowej sprzedaży wypłaty otrzymane wcześniej od sprzedanych sztuk zostają w sumie – historia nie przypisuje wypłat do partii.
 * Stawki podatku nie stosujemy: odejmowany jest wyłącznie podatek zapisany w operacjach (WHT). Na IKE, IKZE i OKI, gdzie podatku
 * od dywidend nie ma, wypłata brutto jest więc wypłatą netto; zostaje tylko podatek pobrany za granicą, jeśli jest w danych.
 * Pozycja znana tylko z raportu stanu nie ma daty zakupu (jej „pierwszy zakup” to dzień raportu) – liczą się wszystkie wypłaty waloru.
 * @param costKnown false = koszt pozycji nieznany (np. tylko z raportu): procentu nie podajemy
 */
export function dividendPayback(parts: Part[], cash: CashEv[], costKnown = true): Payback {
  const since = new Map(parts.map(p => [p.account + '§' + p.symbol, p.fromReport ? '' : p.firstLot?.slice(0, 10) ?? '']))
  let net = 0
  for (const e of cash) {
    if ((e.type !== 'DIVIDEND' && e.type !== 'WHT') || !e.symbol) continue
    const from = since.get(e.account + '§' + e.symbol)
    if (from === undefined || e.date.slice(0, 10) < from) continue
    net += e.pln // podatek u źródła ma kwotę ujemną
  }
  const cost = parts.reduce((s, p) => s + p.cost, 0)
  return { net, pct: costKnown && cost > 0.005 ? (net / cost) * 100 : null }
}
