/** Wypłacone dywidendy: suma brutto, podatek u źródła i netto (w zł po kursach NBP), według waloru i roku. */
import type { CashEv } from './tax'

export interface DivAsset { symbol: string; name: string; gross: number; wht: number; net: number; payments: number; last: string; accounts: string[] }
export interface DivYear { year: number; gross: number; wht: number; net: number }
export interface DivSummary { assets: DivAsset[]; years: DivYear[]; gross: number; wht: number; net: number
  /** Podstawa udziałów na wykresie: suma dodatnich kwot netto przypisanych do walorów. */
  chart: number
  /** Składniki spoza wykresu, ze znakiem. `chart` + suma `others` = `net` (#67). */
  others: { label: string; amount: number; count: number }[] }

/**
 * @param keep które rachunki liczyć (widok sumaryczny albo jeden portfel)
 * @param from/to zakres dat RRRR-MM-DD włącznie (puste – bez ograniczenia)
 * Podatek u źródła przypisany do waloru (WHT z symbolem) pomniejsza jego netto. Podatek i wypłaty bez symbolu oraz walory
 * z niedodatnim netto w okresie (sam podatek, korekta) nie trafiają na wykres – są wymienione osobno w `others`, żeby całość
 * sumowała się do netto. Podatku bez symbolu nie przypisujemy żadnemu walorowi.
 */
export function dividendSummary(cash: CashEv[], names: Map<string, string>, label: (a: string) => string, keep: (a: string) => boolean, from?: string, to?: string): DivSummary {
  const by = new Map<string, DivAsset>(), years = new Map<number, DivYear>()
  let gross = 0, wht = 0, looseGross = 0, looseWht = 0, looseG = 0, looseW = 0
  for (const e of cash) {
    if ((e.type !== 'DIVIDEND' && e.type !== 'WHT') || !keep(e.account)) continue
    const d = e.date.slice(0, 10)
    if ((from && d < from) || (to && d > to)) continue
    const g = e.type === 'DIVIDEND' ? e.pln : 0, w = e.type === 'WHT' ? -e.pln : 0
    gross += g; wht += w
    const y = years.get(e.year) ?? { year: e.year, gross: 0, wht: 0, net: 0 }
    y.gross += g; y.wht += w; y.net += g - w; years.set(e.year, y)
    if (!e.symbol) { if (e.type === 'DIVIDEND') { looseGross += g; looseG++ } else { looseWht += w; looseW++ } continue }
    const a = by.get(e.symbol) ?? { symbol: e.symbol, name: names.get(e.symbol) ?? e.symbol, gross: 0, wht: 0, net: 0, payments: 0, last: d, accounts: [] }
    a.gross += g; a.wht += w; a.net += g - w
    if (e.type === 'DIVIDEND') a.payments++
    if (d > a.last) a.last = d
    const l = label(e.account); if (!a.accounts.includes(l)) a.accounts.push(l)
    by.set(e.symbol, a)
  }
  const all = [...by.values()].sort((a, b) => b.net - a.net)
  const assets = all.filter(a => a.net > 0.005), nonPositive = all.filter(a => a.net <= 0.005 && (Math.abs(a.net) > 0.005 || Math.abs(a.gross) > 0.005 || Math.abs(a.wht) > 0.005))
  const others: DivSummary['others'] = []
  const neg = nonPositive.reduce((x, a) => x + a.net, 0)
  if (nonPositive.length) others.push({ label: `walory bez dodatniej wypłaty w okresie – sam podatek albo korekta (${nonPositive.map(a => a.name).slice(0, 4).join(', ')}${nonPositive.length > 4 ? '…' : ''})`, amount: neg, count: nonPositive.length })
  if (looseG) others.push({ label: 'wypłaty bez symbolu waloru', amount: looseGross, count: looseG })
  if (looseW) others.push({ label: 'podatek u źródła bez przypisania do waloru', amount: -looseWht, count: looseW })
  return {
    assets: [...assets, ...nonPositive],
    years: [...years.values()].sort((a, b) => a.year - b.year),
    gross, wht, net: gross - wht, chart: assets.reduce((x, a) => x + a.net, 0), others,
  }
}

/** Lata, w których są dywidendy albo pobrany od nich podatek (do wyboru okresu). */
export const dividendYears = (cash: CashEv[], keep: (a: string) => boolean) =>
  [...new Set(cash.filter(e => (e.type === 'DIVIDEND' || e.type === 'WHT') && keep(e.account)).map(e => e.year))].sort((a, b) => b - a)
