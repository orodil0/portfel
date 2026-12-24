/** M4: karta „Majątek netto” i „Dostępne środki” na pulpicie. Pojawia się, gdy jest choć jeden wpis majątku poza rachunkami. */
import { useMemo } from 'react'
import { db } from '../db'
import { useLive, type Model } from '../model'
import { performance } from '../core/performance'
import { savingsSummary } from '../core/wealth'
import { loansSummary } from '../core/loans'
import { propertiesSummary } from '../core/property'
import { netWorth } from '../core/netWorth'
import { localDay } from '../core/day'
import { useRates } from '../ui/wealthRates'
import { usePriceIndex } from '../ui/propertyIndex'
import { MEASURES } from '../ui/labels'
import { date, zl } from '../fmt'

const PART = { investments: 'Inwestycje', savings: 'Oszczędności', properties: 'Nieruchomości', loans: 'Zobowiązania' } as const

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
