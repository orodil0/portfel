import { localDay } from './day'
import type { Account, Snapshot, SnapshotPos } from './types'
import { isAssetId, newAssetId } from './assetId'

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
export function buildManualReport(a: Account, asOf: string, rows: ManualRow[], cash: number | null, previous?: Snapshot, today = localDay(), makeId: () => string = () => newAssetId()): Snapshot {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error('Podaj datę stanu.')
  if (asOf > today) throw new Error('Data stanu nie może być z przyszłości.')
  if (cash !== null && !Number.isFinite(cash)) throw new Error('Wolne środki: podaj liczbę albo zostaw puste.')
  const seen = new Map<string, { kind: ManualRow['kind']; currency: string; n: number }>()
  const positions: SnapshotPos[] = rows.map((r, i) => {
    const n = i + 1
    const name = r.name.trim()
    if (r.kind === 'amount' && !name && !r.symbol.trim()) throw new Error(`Wiersz ${n}: podaj nazwę aktywa.`)
    // #106 B: nowe aktywo wyceniane kwotą dostaje własny identyfikator, niezależny od nazwy; zapisane wcześniej zachowuje swój
    // (identyfikator albo stary symbol do czasu aktualizacji w karcie „Aktywa wyceniane kwotą”)
    const symbol = r.kind === 'amount' ? (isAssetId(r.symbol) ? r.symbol : r.symbol.trim() ? r.symbol.trim().toUpperCase() : makeId()) : (r.symbol.trim() || slug(name)).toUpperCase()
    if (!symbol) throw new Error(`Wiersz ${n}: podaj symbol albo nazwę.`)
    // ten sam walor może wystąpić kilka razy jako osobne partie (np. obligacje kupione w dwóch terminach – tak podaje je raport brokera);
    // pulpit sumuje partie. Aktywo wyceniane kwotą musi być jedno, a partie jednego waloru – w tej samej walucie.
    const first = seen.get(symbol)
    if (first && (r.kind === 'amount' || first.kind === 'amount')) throw new Error(`Wiersz ${n}: ${symbol} występuje dwa razy – aktywo wyceniane kwotą wpisz w jednym wierszu.`)
    if (first && first.currency !== r.currency) throw new Error(`Wiersz ${n}: ${symbol} ma inną walutę niż w wierszu ${first.n} – partie tego samego waloru muszą mieć jedną walutę.`)
    if (!first) seen.set(symbol, { kind: r.kind, currency: r.currency, n })
    if (!r.currency) throw new Error(`Wiersz ${n}: podaj walutę.`)
    if (r.price !== null && (!Number.isFinite(r.price) || r.price < 0)) throw new Error(`Wiersz ${n}: cena/kwota musi być liczbą ≥ 0.`)
    if (r.cost !== null && (!Number.isFinite(r.cost) || r.cost < 0)) throw new Error(`Wiersz ${n}: koszt musi być liczbą ≥ 0.`)
    const quantity = r.kind === 'amount' ? 1 : r.quantity
    if (!(quantity > 0)) throw new Error(`Wiersz ${n}: liczba jednostek musi być większa od zera.`)
    const noPrice = r.price === null
    return { symbol, name: name || (isAssetId(symbol) ? 'Aktywo wyceniane kwotą' : symbol), quantity, price: r.price, currency: r.currency, value: noPrice ? 0 : +(quantity * r.price!).toFixed(2),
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

/** Ceny do tabeli cen ze stanu: jedna na walor (bez aktywów wycenianych kwotą ze starym symbolem z nazwy). Przy kilku partiach – średnia ważona liczbą jednostek; walor z partią bez ceny pomijany. */
export function snapshotPrices(s: Snapshot): { symbol: string; price: number; currency: string }[] {
  const by = new Map<string, { q: number; v: number; currency: string; ok: boolean }>()
  for (const p of s.positions) {
    // #106: aktywo wyceniane kwotą (lokata, nieruchomość) nie ma ceny jednostki – jego kwota nie trafia do wspólnej tabeli cen,
    // bo symbol powstały z nazwy mógłby nadać tę kwotę jako cenę papieru na innym rachunku
    // #106 B: aktywo z własnym identyfikatorem ma symbol, którego nie nosi żaden papier – jego kwota może być ceną (1 jednostka),
    // dzięki czemu rachunek liczony z operacji (po bilansie otwarcia) nadal wycenia to aktywo
    if (p.category === 'Aktywo (kwota)' && !isAssetId(p.symbol)) continue
    const a = by.get(p.symbol) ?? { q: 0, v: 0, currency: p.currency, ok: true }
    if (p.noPrice || p.price === null || p.currency !== a.currency) a.ok = false
    else { a.q += p.quantity; a.v += p.quantity * p.price }
    by.set(p.symbol, a)
  }
  return [...by].filter(([, a]) => a.ok && a.q > 0).map(([symbol, a]) => ({ symbol, price: a.v / a.q, currency: a.currency }))
}
