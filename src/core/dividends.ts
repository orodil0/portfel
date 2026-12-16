/** Wypłacone dywidendy: suma brutto, podatek u źródła i netto (w zł po kursach NBP), według waloru i roku. */
import type { CashEv } from './tax'

export interface DivAsset { symbol: string; name: string; gross: number; wht: number; net: number; payments: number; last: string; accounts: string[] }
export interface DivYear { year: number; gross: number; wht: number; net: number }
export interface DivSummary { assets: DivAsset[]; years: DivYear[]; gross: number; wht: number; net: number }

/**
 * @param keep które rachunki liczyć (widok sumaryczny albo jeden portfel)
 * @param from/to zakres dat RRRR-MM-DD włącznie (puste – bez ograniczenia)
 * Podatek u źródła przypisany do waloru (WHT z symbolem) pomniejsza jego netto; WHT bez symbolu liczy się tylko w sumie.
 */
export function dividendSummary(cash: CashEv[], names: Map<string, string>, label: (a: string) => string, keep: (a: string) => boolean, from?: string, to?: string): DivSummary {
  const by = new Map<string, DivAsset>(), years = new Map<number, DivYear>()
  let gross = 0, wht = 0
  for (const e of cash) {
    if ((e.type !== 'DIVIDEND' && e.type !== 'WHT') || !keep(e.account)) continue
    const d = e.date.slice(0, 10)
    if ((from && d < from) || (to && d > to)) continue
    const g = e.type === 'DIVIDEND' ? e.pln : 0, w = e.type === 'WHT' ? -e.pln : 0
    gross += g; wht += w
    const y = years.get(e.year) ?? { year: e.year, gross: 0, wht: 0, net: 0 }
    y.gross += g; y.wht += w; y.net += g - w; years.set(e.year, y)
    if (!e.symbol) continue
    const a = by.get(e.symbol) ?? { symbol: e.symbol, name: names.get(e.symbol) ?? e.symbol, gross: 0, wht: 0, net: 0, payments: 0, last: d, accounts: [] }
    a.gross += g; a.wht += w; a.net += g - w
    if (e.type === 'DIVIDEND') a.payments++
    if (d > a.last) a.last = d
    const l = label(e.account); if (!a.accounts.includes(l)) a.accounts.push(l)
    by.set(e.symbol, a)
  }
  return {
    assets: [...by.values()].filter(a => Math.abs(a.gross) > 0.005).sort((a, b) => b.net - a.net),
    years: [...years.values()].sort((a, b) => a.year - b.year),
    gross, wht, net: gross - wht,
  }
}

/** Lata, w których są dywidendy (do wyboru okresu). */
export const dividendYears = (cash: CashEv[], keep: (a: string) => boolean) =>
  [...new Set(cash.filter(e => e.type === 'DIVIDEND' && keep(e.account)).map(e => e.year))].sort((a, b) => b - a)
