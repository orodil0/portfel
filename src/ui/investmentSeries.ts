/** Dane rynkowe i historia wartości rachunków (wydzielone z pulpitu, używa ich też karta majątku netto). */
import { useEffect, useMemo, useState } from 'react'
import { useLive, type Model } from '../model'
import { getMeta, setMeta } from '../db'
import type { Tx, Valuation } from '../core/types'
import type { Series } from '../core/sources/types'
import { loadInflation, loadSeries, seriesFor } from '../feedData'
import { confirmedSplits, splitViews, type SplitViews } from '../core/splits'
import { coverage as capitalCoverage } from '../core/capital'
import { bondValueAt, reportBondLots } from '../core/bondLots'
import { bondInfo } from '../core/bonds'
import { performance } from '../core/performance'
import { addSeries, confirmedSeries, pointAt, reportedSeries, splitBreak, valueSeries } from '../core/history'
import { PRICE_METHOD } from '../core/sources/feed'
import { reportState } from '../core/reports'
import { localDay } from '../core/day'
import { dayPl } from './LineChart'
export function useMarket(m: Model, bench: 'SP500' | 'WIG20TR' | 'HICP', keep: (a: string) => boolean) {
  const [data, setData] = useState<{ prices: Map<string, Series>; bench: Series | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // oznaczenie kursu jako błędnego (i cofnięcie) przelicza notowania od nowa
  const bad = (useLive(() => getMeta<string[]>('badQuotes', [])) ?? []).join()
  const symbols = useMemo(() => [...new Set(m.tx.filter(t => keep(t.account)).map(t => t.symbol).filter(Boolean) as string[])].sort(), [m.tx, keep])
  useEffect(() => {
    let live = true
    setErr(null)
    ;(async () => {
      const prices = new Map<string, Series>()
      for (const s of symbols) { const x = await seriesFor(s); if (x) prices.set(s, x) }
      const first = [...prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] ?? localDay()
      const b = bench === 'HICP' ? await loadInflation() : await loadSeries(bench)
      const now = new Date().toISOString()
      if (bench === 'SP500') await m.fx.ensure('USD', first, now)
      // notowania w walucie innej niż operacje na walorze (np. zakup w zł, seria w EUR): kursy NBP od pierwszej operacji, nie od pierwszej operacji w tej walucie
      const firstTx = m.tx.filter(t => keep(t.account)).map(t => t.date).sort()[0]
      const need = new Set([...prices.values()].map(x => x.currency ?? 'PLN').filter(c => c !== 'PLN'))
      if (firstTx && need.size) { for (const c of need) await m.fx.ensure(c, firstTx, now); await setMeta('fx', m.fx.cache) }
      if (live) setData({ prices, bench: b })
    })().catch(e => live && setErr(String(e?.message ?? e)))
    return () => { live = false }
  }, [symbols.join(), bench, bad])
  return { data, err }
}

/** Widoki kursu z uwzględnieniem podziałów akcji – tylko walory z operacjami i bez konfliktu symbolu. */
export function splitViewsOf(m: Model, keep: (a: string) => boolean, prices: Map<string, Series> | undefined) {
  const out = new Map<string, SplitViews>()
  if (prices) for (const [s, x] of prices) if (!m.conflicts.has(s) && m.tx.some(t => t.symbol === s)) out.set(s, splitViews(x.points, x.splits, confirmedSplits(m.tx, s, keep)))
  return out
}

/** Obligacje z rachunków znanych tylko z raportów: gdy użytkownik nie wpisał wpłat, zakup wynika z nazwy serii (miesiąc, 100 zł za sztukę). */
export function bondsFromReports(m: Model, keep: (a: string) => boolean, today: string) {
  const accounts = m.reports.filter(r => keep(r.account))
  return reportBondLots(m.holdings, new Set(accounts.filter(r => !capitalCoverage(m.capital[r.account], r.asOf, m.capitalConfirmed[r.account]).ok).map(r => r.account)), today)
}

/** Wartość rachunków w podanych dniach – wspólna dla wykresów pulpitu i majątku netto. Rzuca błąd np. przy braku kursu waluty. */
export function investmentSeries({ m, keep, summary, prices, views, valuations, bonds, seriesTx, dates, from, today }: {
  m: Model; keep: (a: string) => boolean; summary: boolean; prices: Map<string, Series>; views: Map<string, SplitViews>; valuations: Valuation[] | undefined
  bonds: ReturnType<typeof reportBondLots>; seriesTx: Tx[]; dates: string[]
  /** Początek okresu: podziały nieuzgodnione po tym dniu przerywają notowania. */ from: string; today: string }) {
  const splitNote: string[] = [], oldMethod: string[] = []
  const hasTx = m.tx.some(t => keep(t.account)), repAcc = m.reports.filter(r => keep(r.account))
  // cena z tabeli cen (ta sama co w wartości portfela) obowiązuje dziś; walory bez notowań historycznych: liniowo od kosztu zakupu do tej ceny
  const cur = new Map<string, { value: number; currency: string; asOf: string }>()
  // #68: klucz rachunek§symbol – ta sama reguła co wycena w podsumowaniu (cena rachunku przed wspólną, w konflikcie bez wspólnej)
  const ck = (account: string | undefined, s: string) => `${account ?? ''}§${s}`
  for (const h of m.holdings) if (!h.fromReport && h.price !== null) cur.set(ck(h.account, h.symbol), { value: h.price, currency: h.priceCurrency ?? 'PLN', asOf: (h.priceAsOf ?? today).slice(0, 10) })
  const bondKeys = new Set<string>()
  for (const l of bonds) { cur.set(ck(l.account, l.symbol), { value: l.value / l.quantity, currency: 'PLN', asOf: today }); bondKeys.add(ck(l.account, l.symbol)) }
  // #66: podział akcji po pierwszej operacji na walorze = przerwa w porównaniu (kurs sprzed podziału jest w nowych sztukach)
  const breaks = new Map<string, string>()
  for (const [s, v] of views) { const br = prices.get(s)?.splits === undefined ? null : splitBreak(v.pending, m.tx.filter(t => t.symbol === s && keep(t.account)).map(t => t.date).sort()[0]); if (br && br > from) { breaks.set(s, br); splitNote.push(`${s} (${dayPl(br)})`) } }
  for (const x of prices.values()) if (x.source?.includes('Yahoo') && x.method !== PRICE_METHOD) oldMethod.push(x.label || x.id)
  const priceAt = (s: string, d: string, account?: string) => {
    const c = cur.get(ck(account, s))
    if (c && d === today) return c
    const x = m.conflicts.has(s) ? undefined : prices.get(s); const v = x && d >= (breaks.get(s) ?? '') ? pointAt(views.get(s)?.raw ?? x.points, d) : null // #68: bez wspólnych notowań dla symbolu w konflikcie; #66: notowań sprzed nieuzgodnionego podziału nie mnożymy przez stare sztuki
    return v !== null ? { value: v, currency: x!.currency ?? 'PLN' } : null
  }
  const vs = valueSeries(seriesTx, keep, priceAt, m.fx, dates, summary, (sym, account) => { const c = cur.get(ck(account, sym)); return c ? { value: c.value, currency: c.currency, date: today } : null },
    // obligacja detaliczna nie ma notowań z natury – także ta z historii albo bilansu otwarcia
    (sym, account) => bondKeys.has(ck(account, sym)) || !!bondInfo(sym))
  const atCost = vs.atCost
  // #63: największy udział wartości wycenionej po koszcie albo szacunkiem w okresie – powyżej progu stopa zwrotu nie jest rynkowa
  const estShare = Math.max(0, ...vs.points.map(p => p.atCost && p.value > 0 ? p.atCost / p.value : 0))
  // wykres wartości obejmuje też rachunki znane tylko z raportów brokera – według dziennych wycen z raportów i ostatniego stanu
  const reported = repAcc.map(r => {
    const pts = (valuations ?? []).filter(v => v.account === r.account && v.date < today).map(v => ({ date: v.date.slice(0, 10), value: v.total }))
    const now = performance(m.engine, m.tx, m.holdings, m.fx, a => a === r.account, undefined, m.reports, m.capital, m.capitalConfirmed).endValue
    const state = reportState(r, m.engine, m.fx).total
    if (state !== null && r.asOf.slice(0, 10) < today && !pts.some(p => p.date === r.asOf.slice(0, 10))) pts.push({ date: r.asOf.slice(0, 10), value: state })
    const c = capitalCoverage(m.capital[r.account], r.asOf, m.capitalConfirmed[r.account]).capital // #93: ta sama reguła pokrycia co w kaflu wyniku i na karcie wpłat
    // #93: wpłata późniejsza niż ostatnia wycena czeka na nowszy stan – nie wchodzi do serii ani do wyniku
    const all = [...pts, { date: today, value: now }]
    // obligacje policzone z nazwy serii są już w serii z wynikiem – z wyceny rachunku zostaje reszta (inne papiery, gotówka)
    const own = bonds.some(l => l.account === r.account)
    const points = own ? all.map(p => ({ date: p.date, value: Math.max(0, p.value - bondValueAt(bonds, r.account, p.date, today)) })) : all
    return { points, name: m.engine.label(r.account), flows: c?.dated ? c.flows : null, own, empty: own && points.every(p => p.value < 0.005) }
  })
  // #93: rachunki z raportów z potwierdzonymi wpłatami z datami mają pełny wynik; pozostałe – tylko wycenę
  const sure = reported.filter(r => r.flows), loose = reported.filter(r => !r.flows && !r.empty)
  const reportedNames = loose.map(r => r.name), bondNames = reported.filter(r => r.own).map(r => r.name), hasResult = hasTx || sure.length > 0 || bonds.length > 0
  const tracked = sure.length ? addSeries(vs.points, confirmedSeries(sure.map(r => ({ points: r.points, flows: r.flows! })), dates)) : vs.points
  const rep = loose.length ? reportedSeries(loose, dates) : null
  const all = rep ? addSeries(tracked, rep) : tracked
  /** Dzień, od którego wartość każdego rachunku znanego tylko z raportów jest już w serii. */
  const reportedSince = loose.map(r => r.points.map(p => p.date).sort()[0]).sort().at(-1)
  // `own` = seria samych operacji (bez rachunków z raportów) – podstawa rankingu wpływu walorów (13b)
  return { atCost, estShare, own: vs.points, tracked, reported: rep, all, reportedNames, bondNames, hasResult, splitNote, oldMethod, reportedSince }
}
