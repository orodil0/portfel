/** Mapa wyników: napisy dopasowane do kafelka, powiększone szczegóły po najechaniu (na dotyku po dotknięciu), kliknięcie prowadzi do pozycji. */
import { useState } from 'react'

export const GOTO_POSITION = 'portfel:pozycja'
export interface MapTile { name: string; value: number; gain: number | null; ret: number | null; sub: string; annual: number | null; rest?: boolean }
interface Rect { x: number; y: number; w: number; h: number }

export function ResultMap({ tiles, rects, cap, mapMode, periodLabel, zl, pc }: { tiles: MapTile[]; rects: Rect[]; cap: number; mapMode: 'buy' | 'period'; periodLabel: string; zl: (v: number) => string; pc: (v: number | null) => string }) {
  const [at, setAt] = useState<{ i: number; touch: boolean } | null>(null)
  const [touch, setTouch] = useState(false)
  const go = (t: MapTile) => { setAt(null); window.dispatchEvent(new CustomEvent(GOTO_POSITION, { detail: t.rest ? null : t.name })) }
  const gain = (t: MapTile) => t.gain === null ? null : `${t.gain >= 0 ? '+' : '−'}${zl(Math.abs(t.gain))}`
  const open = at && tiles[at.i] ? { t: tiles[at.i], r: rects[at.i], touch: at.touch } : null
  return (
    <div className="treemap res" role="group" aria-label={`Pozycje według wartości; kolor to ${mapMode === 'buy' ? 'wynik od zakupu' : 'wynik pozycji w okresie'}`}
      onPointerLeave={e => { if (e.pointerType === 'mouse') setAt(null) }} onKeyDown={e => { if (e.key === 'Escape') setAt(null) }}>
      {tiles.map((t, i) => { const r = rects[i]; const k = t.ret === null ? 0 : Math.min(1, Math.abs(t.ret) / cap); return (
        <div key={t.name} className={'tile ' + (t.ret === null ? 'none' : t.ret >= 0 ? 'up' : 'down') + (k > 0.45 ? ' strong' : '') + (at?.i === i ? ' on' : '')}
          style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%`, ['--k' as any]: (0.12 + 0.88 * k).toFixed(2) }}
          role="button" tabIndex={0} aria-label={`${t.name}: wartość ${zl(t.value)}, ${pc(t.ret)} – pokaż pozycję`}
          onPointerEnter={e => { if (e.pointerType === 'mouse') setAt({ i, touch: false }) }}
          onPointerDown={e => setTouch(e.pointerType !== 'mouse')}
          onClick={() => { if (touch && at?.i !== i) setAt({ i, touch: true }); else go(t); setTouch(false) }}
          onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setAt({ i, touch: false }) }} onBlur={() => setAt(a => a?.i === i && !a.touch ? null : a)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(t) } }}>
          <div className="in"><b>{t.name}</b><span className="num l1">{pc(t.ret)}</span>
            {mapMode === 'buy' && t.gain !== null && <span className="num small l2">{gain(t)}</span>}
            {mapMode === 'buy' && t.annual !== null && <span className="num small l3">śr. {pc(t.annual)}/rok</span>}</div></div>) })}
      {open && <div className={'mapcard' + (open.touch ? ' touch' : '')} role="status"
        style={{ left: `clamp(0px, calc(${open.r.x + open.r.w / 2}% - 115px), calc(100% - 230px))`, ...(open.r.y + open.r.h / 2 < 50 ? { top: `${open.r.y}%` } : { bottom: `${100 - open.r.y - open.r.h}%` }) }}>
        <b>{open.t.name}</b>{open.t.sub && <div className="small muted">{open.t.sub}</div>}
        <div className="num">Wartość {zl(open.t.value)}</div>
        <div className="num">{mapMode === 'buy' ? 'Zysk niezrealizowany' : `Wynik w okresie ${periodLabel}`}: {pc(open.t.ret)}{mapMode === 'buy' && open.t.gain !== null && ` (${gain(open.t)})`}</div>
        {mapMode === 'buy' && open.t.annual !== null && <div className="num small">średnio {pc(open.t.annual)} rocznie</div>}
        {open.touch ? <button className="small primary" onClick={() => go(open.t)}>{open.t.rest ? 'Pokaż pozycje ›' : 'Pokaż pozycję ›'}</button> : <div className="small muted">Kliknij, aby przejść do pozycji</div>}
      </div>}
    </div>)
}
