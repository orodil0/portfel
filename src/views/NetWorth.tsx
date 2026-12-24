/** M4: karta „Majątek netto” i „Dostępne środki” na pulpicie. Pojawia się, gdy jest choć jeden wpis majątku poza rachunkami. */
import { useEffect, useMemo, useState } from 'react'
import { db } from '../db'
import { useLive, type Model } from '../model'
import { performance } from '../core/performance'
import { savingsSummary } from '../core/wealth'
import { loansSummary } from '../core/loans'
import { propertiesSummary } from '../core/property'
import { historyStart, monthPoints, netWorth, netWorthAt } from '../core/netWorth'
import type { WealthItem } from '../core/wealth'
import type { PriceIndex } from '../core/property'
import { bondTx } from '../core/bondLots'
import { bondsFromReports, investmentSeries, splitViewsOf, useMarket } from '../ui/investmentSeries'
import { LineChart } from '../ui/LineChart'
import { localDay } from '../core/day'
import { useRates } from '../ui/wealthRates'
import { usePriceIndex } from '../ui/propertyIndex'
import { MEASURES } from '../ui/labels'
import { date, moneyShort, sign, zl, zlSigned } from '../fmt'

const PART = { investments: 'Inwestycje', savings: 'Oszczędności', properties: 'Nieruchomości', loans: 'Zobowiązania' } as const

/** Poniżej tego udziału wartości bez notowań nie oznaczamy historii jako szacunku (ta sama granica co przy stopie zwrotu). */
const EST_LIMIT = 0.05
const everyAccount = () => true

/** Zmiana od początku roku i wykres z końców miesięcy. */
function NetWorthHistory({ m, items, ix, total, investments }: { m: Model; items: WealthItem[]; ix: PriceIndex | null; total: number; investments: number }) {
  const { data, err } = useMarket(m, 'SP500', everyAccount)
  const valuations = useLive(() => db.valuations.toArray())
  const today = localDay(), newYear = `${+today.slice(0, 4) - 1}-12-31`
  const currencies = [...new Set(items.flatMap(w => 'currency' in w && w.currency !== 'PLN' ? [w.currency] : []))].sort()
  const [fxReady, setFxReady] = useState('')
  useEffect(() => {
    let live = true
    Promise.all(currencies.map(c => m.fx.ensure(c, newYear, new Date().toISOString()).catch(() => {}))).then(() => live && setFxReady(currencies.join()))
    return () => { live = false }
  }, [currencies.join()])
  const history = useMemo(() => {
    if (!data || !valuations || fxReady !== currencies.join()) return null
    try {
      const bonds = bondsFromReports(m, everyAccount, today)
      const run = (from: string) => investmentSeries({ m, keep: everyAccount, summary: true, prices: data.prices, views: splitViewsOf(m, everyAccount, data.prices), valuations, bonds,
        seriesTx: bonds.length ? [...m.tx, ...bondTx(bonds)] : m.tx, dates: monthPoints(from, today), from, today })
      let from = historyStart(items, newYear), series = run(from)
      // rachunki znane tylko z raportów: porównujemy dopiero od ich pierwszej wyceny
      const later = historyStart(items, from, series.reportedSince)
      if (later > from) { from = later; series = run(from) }
      const points = series.all.flatMap(p => {
        if (p.date === today) return [{ date: p.date, value: total }]
        const rate = (c: string) => { try { return m.fx.rate(c, p.date, false) } catch { return null } }
        const value = netWorthAt(items, p.value, p.date, ix, rate)
        return value === null ? [] : [{ date: p.date, value }]
      })
      return { from, points, estimated: series.estShare > EST_LIMIT }
    } catch (e: any) { return { failed: String(e?.message ?? e) } }
  }, [data, valuations, fxReady, items, ix, total, investments, m])

  if (err || (history && 'failed' in history)) return <p className="small muted" data-networth-history>Historii nie udało się policzyć: {err ?? history!.failed}.</p>
  if (!history) return <p className="small muted">Liczę historię…</p>
  const { from, points, estimated } = history as { from: string; points: { date: string; value: number }[]; estimated: boolean }
  if (points.length < 2 || points[0].date >= today) return <p className="small muted" data-networth-history>Zmiana w czasie pojawi się, gdy wpisy będą miały salda z co najmniej dwóch dni.</p>
  const change = total - points[0].value
  return (
    <div data-networth-history>
      <p className="small">{points[0].date === newYear ? 'Od początku roku' : `Od ${date(from)}`}: <b className={`num ${sign(change)}`} data-networth-change>{zlSigned(change)}</b>{estimated && ' (szacunek)'} <span className="muted">– razem z wpłatami i wydatkami, to nie wynik inwestycji</span></p>
      <LineChart zero={false} fmt={moneyShort} tipFmt={zl} tick={moneyShort} lines={[{ name: MEASURES.netWorth, color: 'var(--s1)', points }]} />
    </div>
  )
}

export function NetWorthCard({ m }: { m: Model }) {
  const items = useLive(() => db.wealth.toArray())
  const rates = useRates((items ?? []).flatMap(w => 'currency' in w ? [w.currency] : []))
  const hasProperty = !!items?.some(w => w.kind === 'property')
  const ix = usePriceIndex(hasProperty)
  // zawsze wszystkie rachunki, niezależnie od portfela wybranego w pasku
  const perf = useMemo(() => performance(m.engine, m.tx, m.holdings, m.fx, () => true, undefined, m.reports, m.capital, m.capitalConfirmed), [m])
  if (!items?.length) return null
  if (!rates || (hasProperty && ix === undefined)) return <div className="card" data-networth><h3>{MEASURES.netWorth}</h3><p className="muted">Liczę…</p></div>
  const day = localDay(), rate = (c: string) => rates[c] ?? null
  const savings = savingsSummary(items, day, rate), loans = loansSummary(items, day, rate), props = propertiesSummary(items, ix ?? null, day)
  const cash = perf.cash.reduce((s, c) => s + c.pln, 0)
  const n = netWorth({ investments: perf.endValue, cash, savings, properties: props.value, loans: loans.total })
  const max = Math.max(...n.parts.map(p => Math.abs(p.value)), 0.01)
  const missing = [
    ...(perf.missingPrices > 0 ? [`pozycji bez ceny: ${perf.missingPrices}`] : []),
    ...(m.unpriced.length ? [`rachunków bez przeliczenia na zł: ${m.unpriced.length}`] : []),
    ...[...savings.unconverted.map(r => r.item.name), ...loans.unconverted.map(r => r.item.name)].map(name => `„${name}” bez kursu waluty`),
  ]
  const lockedUntil = savings.rows.filter(r => r.locked && r.amount > 0 && r.item.until).map(r => r.item.until!).sort()[0]
  return (
    <div className="networth-row">
      <div className="card" data-networth>
        <h3>{MEASURES.netWorth} <span className="muted small">– wszystkie rachunki i majątek poza nimi</span></h3>
        <b className="num networth-total" data-networth-total>{zl(n.total)}</b>
        {n.parts.map(p => <div key={p.id} className="bar struct" data-part={p.id}>
          <span className="bl">{PART[p.id]}</span><span className="bv">{zl(p.value)}</span>
          <span className="bt"><span style={{ width: `${(Math.abs(p.value) / max) * 100}%`, ...(p.value < 0 ? { background: 'var(--neg)' } : {}) }} /></span></div>)}
        {missing.length > 0 && <p className="small warn" data-networth-missing>Kwota niepełna – {missing.join(', ')}.</p>}
        {!missing.length && <NetWorthHistory m={m} items={items} ix={ix ?? null} total={n.total} investments={perf.endValue} />}
        <p className="small muted">Nie wchodzi do wyniku inwestycji, stopy zwrotu ani podatku. <a href="#oszczednosci">Oszczędności, nieruchomości i zobowiązania ›</a></p>
      </div>
      <section className="kpi" data-available>
        <span>{MEASURES.availableCash}</span><b className="num">{zl(n.available)}</b>
        <span>wolne środki na rachunkach {zl(cash)} + konta i gotówka {zl(savings.available)}</span>
        {n.locked > 0 && <span data-locked>zablokowane na lokatach {zl(n.locked)}{lockedUntil ? `, najbliższy koniec ${date(lockedUntil)}` : ''}</span>}
      </section>
    </div>
  )
}
