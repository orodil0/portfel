/** Nagłe skoki kursu w notowaniach: użytkownik rozstrzyga, czy kurs jest prawdziwy, a błędny ukrywa (z cofnięciem). */
import { symLabel } from '../core/assetId'
import { orphanSplits, quoteJumps, ratioLabel, type SplitHint, type SplitViews } from '../core/splits'
import { qtyAfter, txOrder } from '../core/lots'
import type { Series } from '../core/sources/types'
import { db, getMeta, setMeta } from '../db'
import { badKey, markBadQuote, restoreQuote } from '../feedData'
import { useLive, type Model } from '../model'
import { dayPl } from './LineChart'
import { offerUndo } from './Undo'

const rate = (v: number) => String(+v.toFixed(4)).replace('.', ',')

export function QuoteJumpsCard({ m, keep, prices, views, hints }: {
  m: Model; keep: (a: string) => boolean; prices: Map<string, Series> | undefined; views: Map<string, SplitViews>; hints: SplitHint[] }) {
  const ok = useLive(() => getMeta<string[]>('jumpOk', [])) ?? []
  const asked = new Set(hints.map(h => h.symbol + '§' + h.date))
  const rows = [...(prices ?? [])].flatMap(([symbol, x]) => {
    if (m.conflicts.has(symbol)) return []
    const mine = m.tx.filter(t => t.symbol === symbol && keep(t.account)).sort(txOrder)
    // tylko skoki, przy których walor był w portfelu; o skoku z pytaniem o podział nie pytamy drugi raz
    const held = (d: string) => [...new Set(mine.map(t => t.account))].some(a => mine.filter(t => t.account === a && t.date.slice(0, 10) <= d).reduce((q, t) => qtyAfter(q, t), 0) > 1e-9)
    return quoteJumps(x.points).filter(j => held(j.date) && !asked.has(symbol + '§' + j.date) && !ok.includes(badKey(x.id, j.date))).map(j => ({ symbol, id: x.id, ...j }))
  })
  const orphans = orphanSplits(m.tx, views, keep)
  if (!rows.length && !orphans.length) return null
  return (
    <div className="card" id="skok-kursu"><h3>Nagły skok kursu</h3>
      {rows.length > 0 && <p className="small muted">Kurs zmienił się co najmniej dwukrotnie między kolejnymi notowaniami. Źródło notowań czasem podaje kurs w złej walucie. Ukryty kurs nie wchodzi do wyceny ani na wykres; cofniesz to w Transakcjach.</p>}
      {rows.map(r => <div key={r.symbol + r.date} className="row" style={{ gap: 8, flexWrap: 'wrap' }} data-jump={r.symbol}>
        <span className="small"><b>{symLabel(r.symbol)}</b> · {dayPl(r.date)}: <span className="num">{rate(r.value)}</span> (wcześniej <span className="num">{rate(r.prev)}</span>{r.returned && ', potem kurs wrócił'})</span>
        <span><button className="primary" onClick={async () => offerUndo(`Ukryto kurs ${symLabel(r.symbol)} z ${dayPl(r.date)}`, await markBadQuote(r.id, r.date, [r.symbol]))}>To błędny kurs</button>{' '}
          <button onClick={async () => setMeta('jumpOk', [...(await getMeta<string[]>('jumpOk', [])), badKey(r.id, r.date)])}>Kurs jest poprawny</button></span></div>)}
      {orphans.map(t => <div key={t.id} className="row" style={{ gap: 8, flexWrap: 'wrap' }} data-orphan-split={t.symbol}>
        <span className="small warn">Podział <b>{symLabel(t.symbol!)}</b> {ratioLabel(t.quantity)} z {dayPl(t.date.slice(0, 10))} nie ma już skoku w notowaniach, a nadal zmienia liczbę sztuk. Jeśli spółka nie dzieliła akcji, cofnij go.</span>
        <button onClick={async () => { const row = await db.tx.get(t.id!); if (!row) return; await db.tx.delete(t.id!); offerUndo(`Cofnięto podział ${symLabel(t.symbol!)}`, () => db.tx.put(row)) }}>Cofnij podział</button></div>)}
    </div>)
}

export function BadQuotesCard() {
  const bad = useLive(() => getMeta<string[]>('badQuotes', [])) ?? []
  if (!bad.length) return null
  return (
    <div className="card" id="bledne-kursy"><h3>Kursy oznaczone jako błędne</h3>
      {bad.map(k => { const [id, d] = k.split('§'); return (
        <div key={k} className="row" data-bad-quote={id}><span className="small grow"><b>{id}</b> · {dayPl(d!)} – pomijany w wycenie i na wykresach</span>
          <button onClick={() => restoreQuote(k)}>Przywróć kurs</button></div>) })}
    </div>)
}
