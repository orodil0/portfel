import type { Account, Snapshot, SnapshotPos } from './types'

/** Ręczny stan rachunku na dzień (plan B2, decyzja: ręczny raport stanu = ta sama ścieżka co raport brokera). */
export interface ManualRow {
  /** units: liczba jednostek × cena; amount: aktywo wyceniane kwotą (lokata, nieruchomość). */
  kind: 'units' | 'amount'
  symbol: string
  name: string
  quantity: number
  /** Cena jednostki (units) albo kwota (amount); null = brak ceny, wartość nieznana. */
  price: number | null
  currency: string
  /** Koszt nabycia w zł (opcjonalnie) – bez niego wynik na pozycji jest nieznany. */
  cost: number | null
}

const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9.]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)

/** Sprawdza wiersze i buduje raport. Rzuca błąd z numerem wiersza. */
export function buildManualReport(a: Account, asOf: string, rows: ManualRow[], cash: number | null, previous?: Snapshot, today = new Date().toISOString().slice(0, 10)): Snapshot {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error('Podaj datę stanu.')
  if (asOf > today) throw new Error('Data stanu nie może być z przyszłości.')
  if (cash !== null && !Number.isFinite(cash)) throw new Error('Wolne środki: podaj liczbę albo zostaw puste.')
  const seen = new Set<string>()
  const positions: SnapshotPos[] = rows.map((r, i) => {
    const n = i + 1
    const name = r.name.trim(), symbol = (r.symbol.trim() || slug(name)).toUpperCase()
    if (!symbol) throw new Error(`Wiersz ${n}: podaj symbol albo nazwę.`)
    if (seen.has(symbol)) throw new Error(`Wiersz ${n}: ${symbol} występuje dwa razy.`)
    seen.add(symbol)
    if (!r.currency) throw new Error(`Wiersz ${n}: podaj walutę.`)
    if (r.price !== null && (!Number.isFinite(r.price) || r.price < 0)) throw new Error(`Wiersz ${n}: cena/kwota musi być liczbą ≥ 0.`)
    if (r.cost !== null && (!Number.isFinite(r.cost) || r.cost < 0)) throw new Error(`Wiersz ${n}: koszt musi być liczbą ≥ 0.`)
    const quantity = r.kind === 'amount' ? 1 : r.quantity
    if (!(quantity > 0)) throw new Error(`Wiersz ${n}: liczba jednostek musi być większa od zera.`)
    const noPrice = r.price === null
    return { symbol, name: name || symbol, quantity, price: r.price, currency: r.currency, value: noPrice ? 0 : +(quantity * r.price!).toFixed(2),
      valueCurrency: r.currency, cost: r.cost, category: r.kind === 'amount' ? 'Aktywo (kwota)' : undefined, ...(noPrice ? { noPrice: true } : {}) }
  })
  if (previous && previous.account !== a.key) throw new Error('Wczytany stan należy do innego rachunku – zamknij formularz i otwórz go ponownie.')
  const prev = previous ? { ...previous, previous: undefined } : undefined
  return { account: a.key, broker: a.broker, number: a.number, asOf: asOf + 'T23:59:59', positions, ...(cash === null ? {} : { cash }), manual: true, ...(prev ? { previous: prev } : {}) }
}

/** Wiersze formularza z zapisanego raportu (do edycji). */
export function rowsFrom(s: Snapshot | undefined): ManualRow[] {
  return (s?.positions ?? []).map(p => ({ kind: p.category === 'Aktywo (kwota)' ? 'amount' : 'units', symbol: p.symbol, name: p.name,
    quantity: p.quantity, price: p.noPrice ? null : p.price ?? (p.quantity ? p.value / p.quantity : null), currency: p.valueCurrency, cost: p.cost }))
}

/** #49: poprzedni stan zapisany pod rachunkiem, do którego nie należy (skutek dawnego błędu formularza). Nie da się go przywrócić. */
export const foreignPrevious = (s: Snapshot | null | undefined) => !!s?.previous && s.previous.account !== s.account
