/** Pulpit w wariancie B 2.0: wartość i wynik okresu, kafelki, trend vs benchmark, mapa wyników, liderzy i maruderzy. */
import { useEffect, useMemo, useState } from 'react'
import type { Model } from '../model'
import { performance } from '../core/performance'
import { periodGain, pointAt, sampleDates, twr, valueSeries } from '../core/history'
import { cumulativeInflation } from '../core/sources/eurostat'
import type { Point, Series } from '../core/sources/types'
import { loadInflation, loadSeries, seriesFor } from '../feedData'
import { LineChart } from './LineChart'
import { squarify } from './treemap'
import { zl } from '../fmt'

export const BENCH = [
  { id: 'SP500', label: 'S&P 500', long: 'S&P 500 (w zł)', fx: 'USD' },
  { id: 'WIG20TR', label: 'WIG20TR', long: 'WIG20TR (z dywidendami)', fx: 'PLN' },
  { id: 'HICP', label: 'Inflacja PL', long: 'Inflacja PL (HICP)', fx: 'PLN' },
] as const
type BenchId = (typeof BENCH)[number]['id']
const PERIODS = [['1T', 7], ['1M', 30], ['3M', 91], ['6M', 182], ['1R', 365], ['Max', 0]] as const
type PeriodId = (typeof PERIODS)[number][0]

const pc = (v: number | null | undefined) => (v === null || v === undefined || isNaN(v) ? '—' : (v < -0.005 ? '−' : v > 0.005 ? '+' : '') + Math.abs(v).toFixed(1).replace('.', ',') + '%')
const pp = (v: number) => Math.abs(v).toFixed(1).replace('.', ',') + ' pp'
const cls = (v: number | null | undefined) => (v === null || v === undefined ? '' : v < -0.005 ? 'neg' : v > 0.005 ? 'pos' : '')
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const spark = (pts: Point[], w = 60, h = 22) => {
  if (pts.length < 2) return ''
  const vs = pts.map(p => p.value), lo = Math.min(...vs), hi = Math.max(...vs)
  return pts.map((p, i) => `${i ? 'L' : 'M'}${((i * w) / (pts.length - 1)).toFixed(1)} ${(3 + (h - 6) * (1 - (p.value - lo) / (hi - lo || 1))).toFixed(1)}`).join(' ')
}

function useMarket(m: Model, bench: BenchId) {
  const [data, setData] = useState<{ prices: Map<string, Series>; bench: Series | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const symbols = useMemo(() => [...new Set(m.tx.map(t => t.symbol).filter(Boolean) as string[])], [m.tx])
  useEffect(() => {
    let live = true
    setErr(null)
    ;(async () => {
      const prices = new Map<string, Series>()
      for (const s of symbols) { const x = await seriesFor(s); if (x) prices.set(s, x) }
      const first = [...prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] ?? new Date().toISOString().slice(0, 10)
      const b = bench === 'HICP' ? await loadInflation(first) : await loadSeries(bench)
      if (bench === 'SP500') await m.fx.ensure('USD', first, new Date().toISOString())
      if (live) setData({ prices, bench: b })
    })().catch(e => live && setErr(String(e?.message ?? e)))
    return () => { live = false }
  }, [symbols.join(), bench])
  return { data, err }
}

export function Dashboard({ m }: { m: Model }) {
  const [bench, setBench] = useState<BenchId>('SP500')
  const [period, setPeriod] = useState<PeriodId>('3M')
  const { data, err } = useMarket(m, bench)
  const perf = performance(m.engine, m.tx, m.holdings, m.fx, () => true)
  const meta = BENCH.find(b => b.id === bench)!
  const today = new Date().toISOString().slice(0, 10)

  // --- wynik okresu (TWR) i benchmark
  let from = today, mine: Point[] = [], bl: Point[] = [], gain = 0, atCost: string[] = [], note = ''
  const firstTx = m.tx.map(t => t.date.slice(0, 10)).sort()[0] ?? today
  const coverage = data ? [...data.prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] : undefined
  if (data && coverage) {
    const earliest = firstTx > coverage ? firstTx : coverage
    const days = PERIODS.find(p => p[0] === period)![1]
    const want = days ? addDays(today, -days) : earliest
    from = want < earliest ? earliest : want
    if (from > want) note = `Dane od ${from} – wcześniej brak notowań.`
    const dates = sampleDates(from, today, days && days <= 182 ? 1 : 3)
    const priceAt = (s: string, d: string) => { const x = data.prices.get(s); const v = x ? pointAt(x.points, d) : null; return v === null ? null : { value: v, currency: x!.currency ?? 'PLN' } }
    try {
      const vs = valueSeries(m.tx, () => true, priceAt, m.fx, dates, true)
      mine = twr(vs.points); gain = periodGain(vs.points); atCost = vs.atCost
    } catch (e: any) { note = String(e?.message ?? e) }
    const b = data.bench
    if (b?.points.length) try {
      if (bench === 'HICP') bl = dates.map(d => ({ date: d, value: cumulativeInflation(b.points, from, d) })).filter(p => !isNaN(p.value))
      else {
        const fx = (d: string) => (meta.fx === 'PLN' ? 1 : m.fx.rate(meta.fx, d, false))
        const v0 = pointAt(b.points, from, 10)
        if (v0) { const base = v0 * fx(from); bl = dates.flatMap(d => { const v = pointAt(b.points, d, 10); return v === null ? [] : [{ date: d, value: (v * fx(d) / base - 1) * 100 }] }) }
      }
    } catch { bl = [] }
  }
  const my = mine.at(-1)?.value ?? null, bv = bl.at(-1)?.value ?? null
  const diff = my !== null && bv !== null ? my - bv : null

  // --- pozycje: wynik w okresie z notowań (cena w zł na początku i dziś)
  const bySym = new Map<string, { symbol: string; name: string; value: number }>()
  for (const h of m.holdings) if (h.value !== null) { const g = bySym.get(h.symbol) ?? { symbol: h.symbol, name: h.name ?? h.symbol, value: 0 }; g.value += h.value; bySym.set(h.symbol, g) }
  const pos = [...bySym.values()].map(g => {
    const s = data?.prices.get(g.symbol)
    let ret: number | null = null, line: Point[] = []
    if (s && data) try {
      const fx = (d: string) => (s.currency && s.currency !== 'PLN' ? m.fx.rate(s.currency, d, false) : 1)
      const p0 = pointAt(s.points, from, 10), p1 = s.points.at(-1)
      if (p0 && p1) { ret = ((p1.value * fx(p1.date)) / (p0 * fx(from)) - 1) * 100; line = s.points.filter(p => p.date >= from) }
    } catch { /* brak kursu waluty */ }
    return { ...g, ret, line }
  }).sort((a, b) => b.value - a.value)
  const withRet = pos.filter(p => p.ret !== null).sort((a, b) => b.ret! - a.ret!)
  const best = withRet[0], worst = withRet.at(-1)

  // --- podatek i możliwa oszczędność (jak w zakładce Optymalizuj)
  const year = +today.slice(0, 4), pit = m.engine.pit38(year)
  const lossesNow = -m.holdings.filter(h => h.wrapper === 'Zwykły' && (h.gain ?? 0) < 0).reduce((s, h) => s + h.gain!, 0)
  const save = Math.min(lossesNow, Math.max(0, pit.income - pit.lossDeduction)) * 0.19

  // --- mapa
  const shown = pos.slice(0, 14)
  const rest = pos.slice(14).reduce((s, p) => s + p.value, 0)
  const tiles = [...shown.map(p => ({ name: p.symbol, value: p.value, ret: p.ret })), ...(rest > 0 ? [{ name: `Pozostałe (${pos.length - 14})`, value: rest, ret: null as number | null }] : [])]
  const rects = squarify(tiles.map(t => t.value))
  const maxAbs = Math.max(1, ...tiles.map(t => Math.abs(t.ret ?? 0)))

  const rows = withRet.length > 6 ? [...withRet.slice(0, 3), ...withRet.slice(-3)] : withRet
  return (
    <>
      <div className="hero">
        <div className="small">Wartość portfela</div>
        <div className="row"><span className="big num">{zl(perf.endValue)}</span><span className={'num up-' + cls(my)}>{pc(my)}</span></div>
        <div className="small">{data ? `${zl(gain)} w okresie, bez wpłat i wypłat` : err ? `Notowania niedostępne: ${err}` : 'Wczytuję notowania…'}</div>
        <div className="seg dark" role="group" aria-label="Okres">{PERIODS.map(([id]) => <button key={id} className={period === id ? 'on' : ''} onClick={() => setPeriod(id)}>{id}</button>)}</div>
      </div>
      <div className="tiles">
        <section className="kpi"><span>vs {meta.label}</span><b className={'num ' + cls(diff)}>{diff === null ? '—' : (diff >= 0 ? '+' : '−') + pp(diff)}</b><span>{diff === null ? 'brak danych' : diff >= 0 ? 'portfel lepszy' : 'portfel słabszy'}</span></section>
        <section className="kpi"><span>Podatek {year}</span><b className="num">{zl(pit.taxTotal)}</b><span>{save >= 1 ? `możesz obniżyć o ${zl(save)}` : 'prognoza PIT-38'}</span></section>
        <section className="kpi"><span>Najlepsza</span><b className={'num ' + cls(best?.ret)}>{pc(best?.ret)}</b><span>{best?.name ?? '—'}</span>
          {best && <svg viewBox="0 0 80 22" preserveAspectRatio="none" className="spark" aria-hidden="true"><path d={spark(best.line, 80)} className={'stroke-' + cls(best.ret)} /></svg>}</section>
        <section className="kpi"><span>Najsłabsza</span><b className={'num ' + cls(worst?.ret)}>{pc(worst?.ret)}</b><span>{worst?.name ?? '—'}</span>
          {worst && <svg viewBox="0 0 80 22" preserveAspectRatio="none" className="spark" aria-hidden="true"><path d={spark(worst.line, 80)} className={'stroke-' + cls(worst.ret)} /></svg>}</section>
      </div>
      <div className="card">
        <div className="row"><h3>Trend vs benchmark</h3>{diff !== null && <b className={'num small ' + cls(diff)}>{diff >= 0 ? 'lepiej o ' : 'gorzej o '}{pp(diff)}</b>}</div>
        <div className="seg" role="group" aria-label="Benchmark">{BENCH.map(b => <button key={b.id} className={bench === b.id ? 'on' : ''} onClick={() => setBench(b.id)}>{b.label}</button>)}</div>
        {mine.length > 1 ? <LineChart lines={[{ name: 'Portfel', color: my !== null && my < 0 ? 'var(--neg)' : 'var(--pos)', points: mine }, ...(bl.length ? [{ name: meta.long, color: 'var(--muted)', points: bl, dash: true }] : [])]} />
          : <p className="small muted">{data ? 'Brak notowań dla Twoich instrumentów w tym okresie.' : 'Wczytuję…'}</p>}
        <p className="small muted">Wynik ważony czasem (TWR): wpłaty i wypłaty go nie zmieniają, więc da się go porównać z indeksem. {note}
          {atCost.length > 0 && <> Bez notowań, liczone po koszcie: {atCost.slice(0, 5).join(', ')}{atCost.length > 5 && '…'}.</>}</p>
      </div>
      {tiles.length > 0 && <div className="card"><h3>Mapa wyników</h3>
        <div className="treemap" role="img" aria-label="Pozycje według wartości; kolor to wynik w okresie">
          {tiles.map((t, i) => { const r = rects[i]; const k = t.ret === null ? 0 : Math.min(1, Math.abs(t.ret) / maxAbs); return (
            <div key={t.name} className={'tile ' + (t.ret === null ? 'none' : t.ret >= 0 ? 'up' : 'down') + (k > 0.45 ? ' strong' : '')}
              style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`, ['--k' as any]: (0.12 + 0.88 * k).toFixed(2) }} title={`${t.name}: ${zl(t.value)}, ${pc(t.ret)}`}>
              <b>{t.name}</b><span className="num">{pc(t.ret)}</span></div>) })}
        </div>
        <p className="small muted">Pole = wartość pozycji, kolor = wynik ceny w wybranym okresie (szary: brak notowań).</p></div>}
      {rows.length > 0 && <div className="card"><h3>Liderzy i maruderzy</h3><div className="list">
        {rows.map(r => { const rel = bv === null ? null : r.ret! - bv; return (
          <div key={r.symbol} className="row"><div style={{ flex: 1, minWidth: 0 }}><b>{r.name}</b>
            {rel !== null && <div className={'small ' + cls(rel)}>{rel >= 0 ? '▲ lepiej od ' : '▼ gorzej od '}{meta.label} o {pp(rel)}</div>}</div>
            <svg viewBox="0 0 60 22" className="spark row-spark" aria-hidden="true"><path d={spark(r.line)} className={'stroke-' + cls(r.ret)} /></svg>
            <b className={'num ' + cls(r.ret)} style={{ width: 64, textAlign: 'right' }}>{pc(r.ret)}</b></div>) })}
      </div></div>}
    </>
  )
}
