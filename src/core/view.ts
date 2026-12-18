import { symLabel } from './assetId'
/** Widok portfela: suma wszystkich rachunków albo jeden portfel (broker lub rachunek) oraz grupowanie pozycji do wyświetlenia. */
import type { Account } from './types'
import type { Holding } from './tax'
import { annualized } from './bonds'

/** '*' = wszystkie rachunki, 'b:<broker>' = wszystkie rachunki u brokera, inaczej klucz rachunku. */
export type Scope = string

export function scopeOptions(accounts: Iterable<Account>): { value: Scope; label: string }[] {
  const list = [...accounts]
  const out = [{ value: '*', label: 'Wszystkie portfele (suma)' }]
  const brokers = [...new Set(list.map(a => a.broker))]
  for (const b of brokers) {
    const mine = list.filter(a => a.broker === b)
    if (mine.length > 1) out.push({ value: 'b:' + b, label: `${b} – ${mine.length} rachunki razem` })
    for (const a of [...mine.filter(x => !x.archived), ...mine.filter(x => x.archived)])
      out.push({ value: a.key, label: `${mine.length > 1 ? '  ' : ''}${a.label}${a.wrapper !== 'Zwykły' ? ` (${a.wrapper})` : ''}${a.archived ? ' · archiwum' : ''}` })
  }
  return out
}

export function scopeKeep(scope: Scope, accounts: Map<string, Account>): (account: string) => boolean {
  if (scope === '*') return () => true
  if (scope.startsWith('b:')) { const b = scope.slice(2); return a => accounts.get(a)?.broker === b }
  return a => a === scope
}

/**
 * Zalecenie 01: rachunek, na który trafi nowa operacja. Kolejność: rachunek wybrany w filtrze listy transakcji, potem rachunek
 * z widoku portfela (pojedynczy rachunek albo pierwszy aktywny u wybranego brokera), na końcu pierwszy aktywny rachunek.
 * Rachunek w archiwum nie przyjmuje nowych operacji, więc nigdy nie jest celem. Zwraca undefined, gdy nie ma aktywnego rachunku.
 */
export function defaultTxAccount(filter: string, scope: Scope, accounts: Iterable<Account>): string | undefined {
  const active = [...accounts].filter(a => !a.archived)
  const has = (k: string) => active.some(a => a.key === k)
  if (filter && has(filter)) return filter
  if (scope.startsWith('b:')) { const hit = active.find(a => a.broker === scope.slice(2)); if (hit) return hit.key }
  else if (scope !== '*' && has(scope)) return scope
  return active[0]?.key
}

export const BOND = /^(EDO|TOS|COI|ROS|ROD|OTS|DOS|DOR|ROR)\d{4}$/
export const isBond = (h: Pick<Holding, 'symbol'> & { category?: string }) => BOND.test(h.symbol) || h.category === 'Obligacje skarbowe'
export const BONDS = 'Obligacje skarbowe'

/** Pozycja do wyświetlenia: jeden walor (z wielu rachunków) albo wszystkie obligacje skarbowe razem. */
export interface Asset {
  key: string; name: string; symbols: string[]; accounts: string[]; labels: string[]
  quantity: number; value: number | null; cost: number
  /** Wynik od zakupu; null, gdy nie znamy kosztu którejś części (np. pozycja tylko z raportu). */
  gain: number | null; gainPct: number | null
  /** Średni wynik roczny od zakupu (ważony kosztem części); null, gdy nieznany. */
  annualPct: number | null
  parts: Holding[]
}

/**
 * Grupuje pozycje. `byAccount` – osobny wiersz na rachunek (lista pozycji), inaczej walor sumowany ze wszystkich rachunków (mapa).
 * `bondsTogether` – wszystkie obligacje skarbowe jako jeden walor.
 */
export function assets(holdings: Holding[], bondsTogether: boolean, byAccount = false): Asset[] {
  const m = new Map<string, Asset>()
  for (const h of holdings) {
    const bond = bondsTogether && isBond(h)
    const key = (bond ? BONDS : h.symbol) + (byAccount ? '§' + h.account : '')
    const a = m.get(key) ?? { key, name: bond ? BONDS : symLabel(h.symbol), symbols: [], accounts: [], labels: [], quantity: 0, value: 0, cost: 0, gain: 0, gainPct: null, annualPct: null, parts: [] }
    a.parts.push(h)
    if (!a.symbols.includes(h.symbol)) a.symbols.push(h.symbol)
    if (!a.accounts.includes(h.account)) { a.accounts.push(h.account); a.labels.push(h.label) }
    a.quantity += h.quantity
    a.value = a.value === null || h.value === null ? null : a.value + h.value
    a.cost += h.cost
    a.gain = a.gain === null || h.gain === null ? null : a.gain + h.gain
    m.set(key, a)
  }
  return [...m.values()].map(a => ({ ...a, gainPct: a.gain !== null && a.cost > 0 ? (a.gain / a.cost) * 100 : null, annualPct: annualOf(a.parts) }))
    .sort((x, y) => (y.value ?? 0) - (x.value ?? 0))
}

/** Średni wynik roczny grupy: wyniki roczne części ważone kosztem (np. różne serie obligacji kupione w różnych latach). */
export function annualOf(parts: Holding[], today = new Date().toISOString()): number | null {
  let w = 0, sum = 0
  for (const h of parts) {
    if (h.value === null || h.gain === null) return null
    const r = annualized(h.value, h.cost, h.firstLot, today)
    if (r === null) return null
    w += h.cost; sum += r * h.cost
  }
  return w > 0 ? sum / w : null
}
