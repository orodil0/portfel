import { db } from '../db'
import { loadIsinSplit, useLive } from '../model'
import type { LotUse, SaleShift, SplitOp } from '../core/isinSplit'
import { date, n2, qty } from '../fmt'

const TYPE_PL: Record<string, string> = { BUY: 'kupno', SELL: 'sprzedaż', SPLIT: 'podział' }
const SOURCE_PL: Record<string, string> = { xtb: 'import XTB', mbank: 'import mBank', csv: 'import CSV', manual: 'wpis ręczny', opening: 'bilans otwarcia' }
const lots = (u: LotUse[], missing: number) => [...u.map(x => `${qty(x.quantity)} szt. z ${date(x.date)} (${x.isin || 'bez ISIN'})`), ...(missing > 1e-9 ? [`${qty(missing)} szt. bez pokrycia`] : [])].join(' + ') || '—'
const money = (v: number | null, c: string) => (v === null ? 'różne waluty' : `${n2(v)} ${c}`)

/**
 * #68 B, etap 1: podgląd rozdziału symbolu z dwoma ISIN na osobne instrumenty. Niczego nie zapisuje –
 * pokazuje proponowany rozdział operacji i cen, różnicę w rozliczeniu sprzedaży i operacje do rozstrzygnięcia.
 */
export function IsinSplitPreview() {
  const data = useLive(async () => { await Promise.all([db.tx.count(), db.snapshots.count(), db.prices.count(), db.meta.get('accountPrices'), db.meta.get('txEdits')]); return loadIsinSplit() })
  if (!data?.previews.length) return null
  const label = (a: string) => data.labels[a] ?? a
  const opRow = (o: SplitOp, i: number) => <tr key={o.id ?? `x${i}`}><td className="l">{date(o.date)}</td><td className="l">{label(o.account)}</td><td className="l">{TYPE_PL[o.type] ?? o.type}</td>
    <td className="r">{o.type === 'SPLIT' ? `× ${qty(o.quantity)}` : qty(o.quantity)}</td><td className="r">{o.type === 'SPLIT' ? '' : `${n2(o.price)} ${o.currency}`}</td>
    <td className="l">{SOURCE_PL[o.source] ?? o.source}{o.inferred && <div className="muted">ISIN przyjęty z rachunku</div>}</td></tr>
  const opHead = <thead><tr><th className="l">Data</th><th className="l">Rachunek</th><th className="l">Operacja</th><th>Sztuki</th><th>Cena</th><th className="l">Źródło</th></tr></thead>
  const saleRow = (s: SaleShift, i: number) => <tr key={s.op.id ?? `s${i}`}><td className="l">{date(s.op.date)}<div className="muted">{label(s.op.account)}</div></td>
    <td className="l">{qty(s.op.quantity)} szt. {s.op.isin ?? 'bez ISIN'}</td>
    <td className="l">{lots(s.now, s.nowMissing)}<div className="muted">koszt {money(s.costNow, s.op.currency)}</div></td>
    <td className="l">{s.op.isin ? <>{lots(s.after, s.afterMissing)}<div className="muted">koszt {money(s.costAfter, s.op.currency)}</div></> : 'do rozstrzygnięcia'}</td>
    <td className="l">{s.changed ? <b>zmiana</b> : 'bez zmian'}{s.uncertain && <div className="muted">niepewne – zależy od operacji do rozstrzygnięcia</div>}</td></tr>
  return (
    <div className="card" id="podglad-rozdzialu"><h3>Podgląd rozdziału instrumentów o tym samym symbolu ({data.previews.length})</h3>
      <p className="small"><b>To tylko podgląd – niczego nie zapisuje i nie zmienia historii.</b> Pokazuje, jak operacje pod jednym symbolem rozeszłyby się między dwa instrumenty (według ISIN), z których partii schodzi sprzedaż dziś, a z których schodziłaby po rozdziale. Koszty w walucie operacji, z prowizją zakupu.</p>
      {data.previews.map(p => <details key={p.symbol} className="small" style={{ marginBottom: 8 }}>
        <summary><b>{p.symbol}</b>: {p.instruments.length} instrumenty{p.unresolved.length ? ` · do rozstrzygnięcia: ${p.unresolved.length}` : ''}{p.sales.some(s => s.changed) ? ` · sprzedaże ze zmianą: ${p.sales.filter(s => s.changed).length}` : ''}</summary>
        {p.instruments.map(i => <div key={i.isin} style={{ marginTop: 8 }}>
          <div><b>{i.isin}</b>{i.names.length ? ` · ${i.names.join(', ')}` : ''} · kupno {qty(i.buys)} szt., sprzedaż {qty(i.sells)} szt.</div>
          <div>Stan po rozdziale: {i.holdings.length ? i.holdings.map(h => `${label(h.account)} ${qty(h.quantity)} szt.${h.reported === undefined ? '' : ` (w stanie rachunku ${qty(h.reported)})`}`).join('; ') : 'brak'}</div>
          <div>Cena: {i.prices.length ? i.prices.map(x => `${n2(x.price)} ${x.currency} z ${date(x.asOf)} (${label(x.account)})`).join('; ') : 'brak ceny, którą da się przypisać bez zgadywania'}</div>
          {i.ops.length > 0 && <div className="scroll"><table className="t small">{opHead}<tbody>{i.ops.map(opRow)}</tbody></table></div>}
        </div>)}
        {(p.commonPrice || p.unassignedPrices.length > 0) && <p style={{ marginTop: 8 }}>
          {p.commonPrice && <>Wspólna tabela cen ma jedną cenę {p.symbol}: {n2(p.commonPrice.price)} {p.commonPrice.currency} z {date(p.commonPrice.asOf)} ({p.commonPrice.source}). Jedna cena nie wyceni obu instrumentów i nie wiadomo, do którego należy – po rozdziale każdy instrument wymaga własnej ceny i własnych notowań. </>}
          {p.unassignedPrices.map(x => <span key={x.account}>Cena {n2(x.price)} {x.currency} wpisana dla rachunku {label(x.account)} nie da się przypisać jednemu instrumentowi. </span>)}
        </p>}
        {p.unresolved.length > 0 && <div style={{ marginTop: 8 }} className="unresolved">
          <div><b>Do rozstrzygnięcia ({p.unresolved.length})</b>: operacje bez ISIN na rachunku, na którym pod tym symbolem są dwa instrumenty. Bez wskazania instrumentu nie da się ich przypisać.</div>
          <div className="scroll"><table className="t small">{opHead}<tbody>{p.unresolved.map(opRow)}</tbody></table></div>
        </div>}
        {p.sales.length > 0 && <div style={{ marginTop: 8 }} className="sales">
          <div><b>Sprzedaże na rachunku z dwoma instrumentami</b> ({p.mixedAccounts.map(label).join(', ')}): dziś partie obu instrumentów stoją w jednej kolejce.</div>
          <div className="scroll"><table className="t small"><thead><tr><th className="l">Sprzedaż</th><th className="l">Co sprzedano</th><th className="l">Dziś schodzi z partii</th><th className="l">Po rozdziale</th><th className="l">Skutek</th></tr></thead><tbody>{p.sales.map(saleRow)}</tbody></table></div>
        </div>}
      </details>)}
    </div>
  )
}
