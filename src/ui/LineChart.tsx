import { useEffect, useRef, useState } from 'react'
import type { Point } from '../core/sources/types'

export interface Line { name: string; color: string; points: Point[]; dash?: boolean }
const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')}%`
/** Podpis osi Y: liczby całkowite bez miejsc po przecinku (+10%), ułamki z jednym (+2,5%). */
export const tickPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Number.isInteger(v) ? Math.abs(v) : Math.abs(v).toFixed(1).replace('.', ',')}%`
const MON = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru']
export const dayPl = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`

/** Podpisy osi czasu: dni (krótki okres), miesiące z rokiem przy styczniu i pierwszym podpisie, albo lata. */
export function timeTicks(dates: string[], max = 6): { date: string; label: string }[] {
  if (!dates.length) return []
  const span = (Date.parse(dates.at(-1)!) - Date.parse(dates[0])) / 864e5
  const pick = <T,>(xs: T[]) => { const every = Math.max(1, Math.ceil(xs.length / max)); return xs.filter((_, i) => i % every === 0) }
  if (span <= 62) return pick(dates).map(d => ({ date: d, label: `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}` }))
  if (span <= 800) {
    const starts = dates.filter((d, i) => i > 0 && d.slice(0, 7) !== dates[i - 1].slice(0, 7))
    return pick(starts).map((d, i, xs) => ({ date: d, label: MON[+d.slice(5, 7) - 1] + (i === 0 || xs[i - 1].slice(0, 4) !== d.slice(0, 4) ? ` ${d.slice(0, 4)}` : '') }))
  }
  const years = dates.filter((d, i) => i > 0 && d.slice(0, 4) !== dates[i - 1].slice(0, 4))
  return pick(years).map(d => ({ date: d, label: d.slice(0, 4) }))
}

/** Skumulowany wynik w % od początku okresu: jedna oś, linia zero, podpisy na końcach, kursor z podpowiedzią. */
/** @param fmt podpis wartości (domyślnie %), @param tick podpis osi Y, @param zero czy oś obejmuje zero (dla kwot – nie). */
export function LineChart({ lines, height, fmt = pct, tipFmt, tick = tickPct, zero = true }: { lines: Line[]; height?: number; fmt?: (v: number) => string; tipFmt?: (v: number) => string; tick?: (v: number) => string; zero?: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  // #17a: 1 jednostka rysunku = 1 px, więc podpisy mają stałą wielkość na każdym ekranie; wysokość clamp(180px, 45vh, 320px)
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 420, vh: typeof window === 'undefined' ? 800 : window.innerHeight })
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => { const w = Math.round(el.clientWidth); if (w > 0) setSize(s => s.w === w && s.vh === window.innerHeight ? s : { w, vh: window.innerHeight }) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el); window.addEventListener('resize', measure)
    return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
  }, [lines.length > 0 && lines.some(l => l.points.length > 1)])
  const W = size.w, H = height ?? Math.min(320, Math.max(180, Math.round(size.vh * 0.45))), R = 54, T = 10, B = 22
  let L = 38
  const all = lines.flatMap(l => l.points)
  if (all.length < 2) return <p className="small muted">Za mało danych do wykresu.</p>
  const dates = [...new Set(all.map(p => p.date))].sort()
  const t0 = Date.parse(dates[0]), t1 = Date.parse(dates[dates.length - 1]) || t0 + 1
  const vs = all.map(p => p.value)
  let lo = zero ? Math.min(0, ...vs) : Math.min(...vs), hi = zero ? Math.max(0, ...vs) : Math.max(...vs)
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad
  const x = (d: string) => L + ((Date.parse(d) - t0) / (t1 - t0 || 1)) * (W - L - R)
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B)
  const step = niceStep((hi - lo) / Math.max(2, Math.floor((H - T - B) / 40)))
  const ticks: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(+v.toFixed(6))
  // lewy margines na podpisy osi Y (np. „300 tys.”)
  L = Math.max(38, 8 + 7 * Math.max(...ticks.map(v => tick(v).length)))
  const xticks = timeTicks(dates, Math.max(2, Math.floor((W - L - R) / 90)))
  const hd = hover !== null ? dates[hover] : null
  const valAt = (l: Line, d: string) => { let v: number | null = null; for (const p of l.points) { if (p.date <= d) v = p.value; else break } return v }
  // podpisy na końcach linii, rozsunięte, żeby się nie nakładały
  const ends = lines.map(l => ({ l, v: l.points.at(-1)?.value ?? 0 })).sort((a, b) => b.v - a.v)
  let lastY = -Infinity
  const labelY = ends.map(e => { const yy = Math.max(y(e.v), lastY + 14); lastY = yy; return { ...e, yy } })
  // z klawiatury: strzałki przesuwają kursor po datach, Escape go chowa
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') return setHover(null)
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const step = e.key === 'ArrowLeft' ? -1 : 1
    setHover(h => h === null ? dates.length - 1 : Math.min(dates.length - 1, Math.max(0, h + step)))
  }
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * (W - L - R) + L
    let best = 0, bd = Infinity
    dates.forEach((d, i) => { const dd = Math.abs(x(d) - px); if (dd < bd) { bd = dd; best = i } })
    setHover(best)
  }
  return (
    <div className="chart" ref={box}>
      <div className="legend small">{lines.map(l => <span key={l.name}><i style={l.dash ? { borderTop: `2px dashed ${l.color}`, height: 0, borderRadius: 0 } : { background: l.color }} />{l.name}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} onKeyDown={onKey} onBlur={() => setHover(null)} aria-label={lines.map(l => `${l.name}: ${fmt(l.points.at(-1)?.value ?? 0)}`).join(', ')}>
        {ticks.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 && zero ? 'zero' : 'grid'} />
          <text x={L - 6} y={y(v) + 4} textAnchor="end" className="ax">{tick(v)}</text></g>)}
        {xticks.map(t => <text key={t.date} x={x(t.date)} y={H - 6} textAnchor={x(t.date) < L + 24 ? 'start' : x(t.date) > W - R - 24 ? 'end' : 'middle'} className="ax xt">{t.label}</text>)}
        {lines.map(l => <polyline key={l.name} fill="none" stroke={l.color} strokeWidth={2} strokeDasharray={l.dash ? '5 4' : undefined} strokeLinejoin="round" points={l.points.map(p => `${x(p.date)},${y(p.value)}`).join(' ')} />)}
        {labelY.map(({ l, v, yy }) => <text key={l.name} x={W - R + 6} y={yy + 4} className="end">{fmt(v)}</text>)}
        {hd && <g><line x1={x(hd)} x2={x(hd)} y1={T} y2={H - B} className="cross" />
          {lines.map(l => { const v = valAt(l, hd); return v === null ? null : <circle key={l.name} cx={x(hd)} cy={y(v)} r={4} fill={l.color} stroke="var(--card)" strokeWidth={2} /> })}</g>}
        <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {hd && <div className="tip small"><b>{dayPl(hd)}</b>{lines.map(l => { const v = valAt(l, hd); return <div key={l.name}><i style={{ background: l.color }} />{l.name}: {v === null ? '—' : (tipFmt ?? fmt)(v)}</div> })}</div>}
    </div>
  )
}
function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1))), n = raw / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p
}
