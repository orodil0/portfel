/** Karta „Dywidendy”: suma wypłat w wybranym okresie, udział walorów (wykres kołowy + lista) i wypłaty per rok. */
import { useState } from 'react'
import { useSort } from './sort'
import type { Model } from '../model'
import { dividendSummary, dividendYears } from '../core/dividends'
import { n2, zl } from '../fmt'

const SLICES = 6
const pct = (v: number) => v.toFixed(1).replace('.', ',') + '%'

/** Wycinek pierścienia od kąta a0 do a1 (w ułamkach obwodu). */
function arc(a0: number, a1: number, r = 50, r0 = 31) {
  if (a1 - a0 >= 0.9999) a1 = a0 + 0.9999
  const p = (a: number, rr: number) => { const t = 2 * Math.PI * a - Math.PI / 2; return `${(60 + rr * Math.cos(t)).toFixed(2)} ${(60 + rr * Math.sin(t)).toFixed(2)}` }
  const big = a1 - a0 > 0.5 ? 1 : 0
  return `M${p(a0, r)} A${r} ${r} 0 ${big} 1 ${p(a1, r)} L${p(a1, r0)} A${r0} ${r0} 0 ${big} 0 ${p(a0, r0)} Z`
}

export function Dividends({ m, keep }: { m: Model; keep: (a: string) => boolean }) {
  const years = dividendYears(m.engine.cash, keep)
  const [range, setRange] = useState<string>('all')
  const [from, setFrom] = useState(''), [to, setTo] = useState('')
  const [hover, setHover] = useState<number | null>(null)
  const today = new Date().toISOString().slice(0, 10)
  const y12 = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)
  const [f, t] = range === 'all' ? ['', ''] : range === '12m' ? [y12, today] : range === 'custom' ? [from, to] : [`${range}-01-01`, `${range}-12-31`]
  const s = dividendSummary(m.engine.cash, m.engine.names, a => m.engine.label(a), keep, f || undefined, t || undefined)
  const srt = useSort(s.assets, { walor: a => a.name, rachunek: a => a.accounts.join(', '), wyplat: a => a.payments, ostatnia: a => a.last, brutto: a => a.gross, podatek: a => a.wht, netto: a => a.net })

  if (!years.length) return (<div className="card"><h3>Dywidendy</h3><p className="small muted">Brak wypłaconych dywidend w tym widoku.</p></div>)

  const positive = s.assets.filter(a => a.net > 0.005)
  const top = positive.slice(0, SLICES), rest = positive.slice(SLICES)
  const restNet = rest.reduce((x, a) => x + a.net, 0)
  const slices = [...top.map((a, i) => ({ name: a.name, net: a.net, color: `var(--c${i + 1})` })),
    ...(rest.length ? [{ name: `Pozostałe (${rest.length})`, net: restNet, color: 'var(--muted)' }] : [])].filter(x => x.net > 0)
  const totalPos = slices.reduce((x, a) => x + a.net, 0)
  let acc = 0
  const arcs = slices.map(x => { const a0 = acc / totalPos; acc += x.net; return { ...x, d: arc(a0, acc / totalPos), share: (x.net / totalPos) * 100 } })
  // jedna wypłata i nic poza nią: wystarczy rachunek w jednym wierszu, bez wykresu
  const single = s.assets.length === 1 && s.assets[0].payments === 1 && !s.others.length ? s.assets[0] : null
  const maxYear = Math.max(1, ...s.years.map(y => y.net))
  const label = range === 'all' ? 'od początku' : range === '12m' ? 'ostatnie 12 mies.' : range === 'custom' ? 'wybrany okres' : range

  return (
    <div className="card">
      <div className="row"><h3>Dywidendy</h3><b className="num">{zl(s.net)}</b></div>
      <div className="seg" role="group" aria-label="Okres dywidend">
        <button className={range === 'all' ? 'on' : ''} aria-pressed={range === 'all'} onClick={() => setRange('all')}>Wszystkie</button>
        <button className={range === '12m' ? 'on' : ''} aria-pressed={range === '12m'} onClick={() => setRange('12m')}>12 mies.</button>
        {years.map(y => <button key={y} className={range === String(y) ? 'on' : ''} aria-pressed={range === String(y)} onClick={() => setRange(String(y))}>{y}</button>)}
        <button className={range === 'custom' ? 'on' : ''} aria-pressed={range === 'custom'} onClick={() => setRange('custom')}>Własny</button>
      </div>
      {range === 'custom' && <div className="row small" style={{ justifyContent: 'flex-start' }}>
        <label>od <input type="date" value={from} max={to || today} onChange={e => setFrom(e.target.value)} style={{ width: 'auto' }} /></label>
        <label>do <input type="date" value={to} min={from} max={today} onChange={e => setTo(e.target.value)} style={{ width: 'auto' }} /></label></div>}
      <p className="small" data-div-sum>Okres {label}: brutto {zl(s.gross)} − podatek u źródła {zl(s.wht)} = <b>netto {zl(s.net)}</b></p>
      {single ? <div className="row" data-div-single><span>{single.name}</span><span className="num">{n2(single.gross)} − {n2(single.wht)} = <b>{zl(single.net)}</b></span></div> : arcs.length > 0 ? <div className="divs">
        <svg viewBox="0 0 120 120" className="donut" role="img" aria-label="Udział walorów w dodatnich dywidendach netto">
          {arcs.map((a, i) => <path key={a.name} d={a.d} fill={a.color} stroke="var(--card)" strokeWidth="1.5" opacity={hover === null || hover === i ? 1 : 0.45}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}><title>{`${a.name}: ${zl(a.net)} (${pct(a.share)})`}</title></path>)}
          <text x="60" y="57" textAnchor="middle" className="donut-t">{hover === null ? (s.others.length ? 'na wykresie' : 'netto') : arcs[hover].name.slice(0, 14)}</text>
          <text x="60" y="70" textAnchor="middle" className="donut-v">{hover === null ? zl(totalPos).replace(/,\d\d/, '') : pct(arcs[hover].share)}</text>
        </svg>
        <div className="list" style={{ flex: 1, minWidth: 220 }}>
          {arcs.map((a, i) => <div key={a.name} className="row" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <span><i className="dot" style={{ background: a.color }} />{a.name}</span>
            <span className="num">{zl(a.net)} <span className="muted small">{pct(a.share)}</span></span></div>)}
        </div>
      </div> : <p className="small muted">{s.others.length ? 'W tym okresie nie ma dodatnich wypłat przypisanych do walorów – są tylko pozycje wymienione niżej.' : 'Brak dywidend w tym okresie.'}</p>}
      {s.others.length > 0 && <div className="small" data-testid="div-recon">
        <div className="row"><span>Na wykresie: dodatnie kwoty netto walorów (100% udziałów)</span><span className="num">{zl(s.chart)}</span></div>
        {s.others.map(o => <div key={o.label} className="row"><span>Poza wykresem: {o.label}</span><span className="num">{o.amount < 0 ? '−' : '+'}{zl(Math.abs(o.amount))}</span></div>)}
        <div className="row"><b>Razem netto w okresie</b><b className="num">{zl(s.net)}</b></div>
      </div>}
      {s.assets.length > 0 && <details><summary className="small">Wszystkie walory ({s.assets.length})</summary>
        <div className="scroll"><table className="t"><thead><tr>{srt.th('walor', 'Walor')}{srt.th('rachunek', 'Rachunek')}{srt.th('wyplat', 'Wypłat', 'r')}{srt.th('ostatnia', 'Ostatnia')}{srt.th('brutto', 'Brutto', 'r')}{srt.th('podatek', 'Podatek u źródła', 'r')}{srt.th('netto', 'Netto', 'r')}</tr></thead>
          <tbody>{srt.rows.map(a => <tr key={a.symbol}><td>{a.name}{a.name !== a.symbol && <span className="muted small"> {a.symbol}</span>}</td><td className="small">{a.accounts.join(', ')}</td>
            <td className="r">{a.payments}</td><td>{a.last}</td><td className="r">{zl(a.gross)}</td><td className="r">{a.wht ? zl(a.wht) : ''}</td><td className="r">{zl(a.net)}</td></tr>)}</tbody></table></div></details>}
      {s.years.length > 1 && <><h4 className="small" style={{ marginBottom: 0 }}>Netto per rok</h4>
        {s.years.map(y => <div key={y.year} className="bar" style={{ gridTemplateColumns: '52px 1fr 110px' }} title={`${y.year}: brutto ${zl(y.gross)}, podatek ${zl(y.wht)}, netto ${zl(y.net)}`}>
          <span className="bl">{y.year}</span><span className="bt"><span style={{ width: `${Math.max(0, y.net / maxYear) * 100}%` }} /></span><span className="bv num">{zl(y.net)}</span></div>)}</>}
      <p className="small muted">Kwoty w zł po kursie NBP z dnia przed wypłatą. Netto = brutto minus podatek pobrany u źródła przez brokera/emitenta; ewentualna dopłata w PIT-38 jest w zakładce Podatek. Uwzględnia wszystkie rachunki w widoku, także IKE/IKZE.</p>
    </div>)
}
