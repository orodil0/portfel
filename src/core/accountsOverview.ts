/**
 * Mapa rachunków: wartość, wpłaty netto i zysk każdego aktywnego rachunku „od początku”.
 * Bez nowych wzorów – każda liczba pochodzi z `performance()` policzonego dla jednego rachunku,
 * więc reguły #93 (pokrycie wpisów wyceną, potwierdzenie kompletności) działają tu tak samo jak w wyniku portfela.
 * „Zysk do wpłat” = zysk ÷ wpłaty netto: osobna miara, nie stopa roczna (tą jest tylko XIRR).
 */
import { accountCurrency, isArchived } from './accounts'
import type { CapitalConfirmed, CapitalFlows } from './capital'
import type { FX } from './fx'
import { performance } from './performance'
import type { Holding, TaxEngine } from './tax'
import type { Account, Snapshot, Tx } from './types'

export type AccountStatus =
  /** wpłaty i zysk znane */ 'ok'
  /** rachunek z raportu bez potwierdzonych wpłat albo z wpisami, których wycena nie pokrywa */ | 'unknown'
  /** pozycja z historii bez ceny: wartość to dolna granica, wyniku nie podajemy */ | 'incomplete'

export interface AccountRow {
  account: string; name: string; kind: string
  /** Wartość rachunku z gotówką, w zł. */
  value: number
  /** Liczba pozycji bez ceny – wartość jest wtedy zaniżona („≥”). */
  missingPrices: number
  /** Rachunek w walucie obcej: wartość także w niej, po dzisiejszym kursie. */
  currency: string | null; valueCcy: number | null
  status: AccountStatus
  netInvested: number | null; profit: number | null
  /** Zysk do wpłat w %, null gdy brak wyniku albo wpłaty netto ≤ 0. */
  profitPct: number | null
  xirr: number | null
  /** Wpłaty potwierdzone bez dat: wynik w zł tak, XIRR nie. */
  undated: boolean
  /** Wpłaty i wypłaty nowsze niż ostatnia wycena – poza wynikiem do nowszego stanu. */
  pending: number
  /** Dlaczego wpisane wpłaty nie wchodzą do wyniku (#93). */
  gap: string[]
  /** #160: sprzedaże bez zakupu w historii (koszt nieznany). */
  uncosted: number
  /** Udział w wartości wszystkich pokazanych rachunków (0–1). */
  share: number
}

export interface AccountsOverview {
  rows: AccountRow[]
  total: { value: number; missingPrices: number; netInvested: number; profit: number; profitPct: number | null; xirr: number | null; covered: number; count: number }
}

export interface OverviewInput {
  engine: TaxEngine; tx: Tx[]; holdings: Holding[]; fx: FX; accounts: Iterable<Account>
  reports?: Snapshot[]; capital?: CapitalFlows; capitalConfirmed?: CapitalConfirmed
}

/** Wiersze mapy rachunków: aktywne rachunki z zakresu, od największej wartości. */
export function accountRows(m: OverviewInput, keep: (account: string) => boolean = () => true, today = new Date().toISOString()): AccountsOverview {
  const perf = (k: (a: string) => boolean) => performance(m.engine, m.tx, m.holdings, m.fx, k, today, m.reports ?? [], m.capital ?? {}, m.capitalConfirmed ?? {})
  const list = [...m.accounts].filter(a => keep(a.key) && !isArchived(a))
  const rows: AccountRow[] = list.map(a => {
    const p = perf(x => x === a.key)
    const gap = p.capitalGaps.flatMap(g => g.missing)
    // #160: sprzedaż bez zakupu w historii – koszt nieznany, więc wyniku rachunku nie pokazujemy
    const status: AccountStatus = p.untracked > 0.005 || gap.length || p.uncosted ? 'unknown' : p.incomplete ? 'incomplete' : 'ok'
    const ok = status === 'ok'
    const currency = (c => (c && c !== 'PLN' ? c : null))(accountCurrency(a, m.tx))
    let valueCcy: number | null = null
    if (currency) try { const r = m.fx.rate(currency, today, false); valueCcy = r ? p.endValue / r : null } catch { valueCcy = null }
    return {
      account: a.key, name: m.engine.label(a.key), kind: m.engine.wrapper(a.key), value: p.endValue, missingPrices: p.missingPrices, currency, valueCcy, status,
      netInvested: ok ? p.netInvested : null, profit: ok ? p.result : null,
      profitPct: ok && p.netInvested > 0.005 ? (p.result / p.netInvested) * 100 : null,
      xirr: ok ? p.xirr : null, undated: p.xirrExcluded.includes(a.key),
      pending: p.pendingCapital.reduce((s, f) => s + f.amount, 0), gap, uncosted: p.uncosted, share: 0,
    }
  }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'pl'))
  const shown = new Set(rows.map(r => r.account)), covered = new Set(rows.filter(r => r.status === 'ok').map(r => r.account))
  const all = perf(a => shown.has(a)), cov = perf(a => covered.has(a))
  const positive = rows.reduce((s, r) => s + Math.max(0, r.value), 0)
  for (const r of rows) r.share = positive > 0 ? Math.max(0, r.value) / positive : 0
  return { rows, total: { value: all.endValue, missingPrices: all.missingPrices, netInvested: cov.netInvested, profit: cov.result,
    profitPct: covered.size && cov.netInvested > 0.005 ? (cov.result / cov.netInvested) * 100 : null, xirr: covered.size ? cov.xirr : null, covered: covered.size, count: rows.length } }
}

/** Próg udziału, poniżej którego rachunek nie dostaje własnego kafelka na mapie. */
export const SMALL_SHARE = 0.03

/** Kafelek zbiorczy „Pozostałe”: rachunki o małym udziale pokazane razem. */
export interface RestTile {
  accounts: AccountRow[]
  value: number; share: number; missingPrices: number
  /** Liczba rachunków z wynikiem; wpłaty i zysk dotyczą tylko ich. */
  covered: number
  netInvested: number; profit: number
  /** Zysk do wpłat w %, tylko gdy wszystkie rachunki mają wynik i wpłaty netto > 0. */
  profitPct: number | null
}

/**
 * Podział mapy: rachunki o udziale co najmniej `min` mają własne kafelki, mniejsze trafiają do jednego kafelka „Pozostałe”.
 * Pojedynczy mały rachunek zostaje pod własną nazwą (kafelek „Pozostałe” z jednym rachunkiem niczego by nie upraszczał).
 * Rachunki o wartości 0 nie mają kafelka. Tabela pod mapą pokazuje zawsze wszystkie rachunki.
 */
export function mapTiles(rows: AccountRow[], min = SMALL_SHARE): { tiles: AccountRow[]; rest: RestTile | null } {
  const shown = rows.filter(r => r.value > 0.005)
  const small = shown.filter(r => r.share < min)
  if (small.length < 2) return { tiles: shown, rest: null }
  const ok = small.filter(r => r.status === 'ok')
  const netInvested = ok.reduce((s, r) => s + r.netInvested!, 0), profit = ok.reduce((s, r) => s + r.profit!, 0)
  return { tiles: shown.filter(r => r.share >= min), rest: {
    accounts: small, value: small.reduce((s, r) => s + r.value, 0), share: small.reduce((s, r) => s + r.share, 0),
    missingPrices: small.reduce((s, r) => s + r.missingPrices, 0), covered: ok.length, netInvested, profit,
    profitPct: ok.length === small.length && netInvested > 0 ? profit / netInvested * 100 : null } }
}

/** Najmniejszy udział pola kafelka w mapie: mniejsze wartości są rysowane w tym minimum, żeby dało się je odczytać i kliknąć. */
export const MIN_TILE_SHARE = 0.015

/** Wagi pól mapy: wartości, a dla najmniejszych kafelków co najmniej `floor` sumy. `raised` mówi, czy któryś kafelek powiększono. */
export function tileWeights(values: number[], floor = MIN_TILE_SHARE): { weights: number[]; raised: boolean } {
  const min = values.reduce((s, v) => s + v, 0) * floor
  const weights = values.map(v => Math.max(v, min))
  return { weights, raised: weights.some((w, i) => w > values[i] + 1e-9) }
}
