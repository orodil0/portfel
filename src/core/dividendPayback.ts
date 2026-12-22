/** Zwrot kosztu otwartej pozycji w dywidendach: dywidendy netto otrzymane od zakupu ÷ koszt zakupu tej pozycji. */
import type { CashEv, Holding, Sale } from './tax'

export interface Payback {
  /** Dywidendy minus podatek u źródła (zł), od dnia najstarszego zakupu pozostającego w pozycji. */
  net: number
  /** `net` ÷ koszt w %; null, gdy koszt jest nieznany albo zerowy. */
  pct: number | null
  /** true, gdy w `net` są wypłaty otrzymane przed którąś sprzedażą tego waloru na tym rachunku – mogły dotyczyć sprzedanych już akcji. */
  mixed?: true
}

type Part = Pick<Holding, 'account' | 'symbol' | 'cost' | 'firstLot'> & Pick<Partial<Holding>, 'fromReport'>

/**
 * Liczone osobno dla każdej części wiersza (rachunek + walor): wypłaty i podatek u źródła z symbolem tego waloru na tym rachunku,
 * z dnia najstarszego otwartego zakupu albo późniejsze. Wypłaty sprzed tego zakupu (od akcji już sprzedanych) nie wchodzą.
 * Po częściowej sprzedaży wypłaty otrzymane wcześniej od sprzedanych sztuk zostają w sumie – historia nie przypisuje wypłat do partii.
 * Stawki podatku nie stosujemy: odejmowany jest wyłącznie podatek zapisany w operacjach (WHT). Na IKE, IKZE i OKI, gdzie podatku
 * od dywidend nie ma, wypłata brutto jest więc wypłatą netto; zostaje tylko podatek pobrany za granicą, jeśli jest w danych.
 * Pozycja znana tylko z raportu stanu nie ma daty zakupu (jej „pierwszy zakup” to dzień raportu) – liczą się wszystkie wypłaty waloru.
 * `mixed` (#164): wypłata z dnia sprzedaży lub sprzed niej, liczona do kwoty, mogła przypadać na sprzedane sztuki – wtedy ekran nie mówi o odzyskaniu kosztu.
 * @param sales sprzedaże (rachunek, walor, data) do wykrywania `mixed`; bez nich `mixed` nie jest ustawiane
 * @param costKnown false = koszt pozycji nieznany (np. tylko z raportu): procentu nie podajemy
 */
export function dividendPayback(parts: Part[], cash: CashEv[], costKnown = true, sales: Pick<Sale, 'account' | 'symbol' | 'date'>[] = []): Payback {
  const lastSale = new Map<string, string>()
  for (const x of sales) { const k = x.account + '§' + x.symbol, d = x.date.slice(0, 10); if (d > (lastSale.get(k) ?? '')) lastSale.set(k, d) }
  const since = new Map(parts.map(p => [p.account + '§' + p.symbol, p.fromReport ? '' : p.firstLot?.slice(0, 10) ?? '']))
  let net = 0, mixed = false
  for (const e of cash) {
    if ((e.type !== 'DIVIDEND' && e.type !== 'WHT') || !e.symbol) continue
    const from = since.get(e.account + '§' + e.symbol)
    if (from === undefined || e.date.slice(0, 10) < from) continue
    net += e.pln // podatek u źródła ma kwotę ujemną
    const sold = lastSale.get(e.account + '§' + e.symbol)
    if (sold && sold >= from && e.date.slice(0, 10) <= sold && e.type === 'DIVIDEND') mixed = true
  }
  const cost = parts.reduce((s, p) => s + p.cost, 0)
  return { net, pct: costKnown && cost > 0.005 ? (net / cost) * 100 : null, ...(mixed ? { mixed: true as const } : {}) }
}
