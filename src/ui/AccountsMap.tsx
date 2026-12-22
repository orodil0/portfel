/** Mapa rachunków: pole = wartość rachunku z gotówką, w nawiasie wpłaty netto i zysk do wpłat; pod mapą tabela z tymi samymi danymi. Zawsze „od początku”. */
import { useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { Model } from '../model'
import { SMALL_SHARE, accountRows, mapTiles, tileWeights, type AccountRow, type RestTile } from '../core/accountsOverview'
import { inCcy, zl, zl0 } from '../fmt'
import { squarify } from './treemap'
import { useSort } from './sort'

const signed = (v: number, f: (x: number) => string) => (v < -0.005 ? '−' : v > 0.005 ? '+' : '') + f(Math.abs(v) < 0.005 ? 0 : Math.abs(v))
const pc = (v: number | null) => (v === null ? '—' : signed(v, x => x.toFixed(2).replace('.', ',') + '%'))
const tone = (v: number | null) => (v === null ? 'none' : v < -0.005 ? 'down' : v > 0.005 ? 'up' : 'none')
const cls = (v: number | null) => (v === null ? '' : v < -0.005 ? 'neg' : v > 0.005 ? 'pos' : '')
const rowId = (a: string) => 'rachunek-' + a.replace(/[^\p{L}\p{N}]+/gu, '-')
const unknownWhy = (r: AccountRow) => (r.gap.length ? 'wpłaty niepotwierdzone' : r.uncosted ? 'sprzedaż bez zakupu w historii' : 'wpłaty nieznane')
/** Treść nawiasu pod wartością: wpłaty i zysk do wpłat albo powód ich braku. */
const bracket = (r: AccountRow) => r.status === 'unknown' ? unknownWhy(r) : r.status === 'incomplete' ? `bez ceny ${r.missingPrices} poz.` : `wpłaty ${zl0(r.netInvested)} · ${pc(r.profitPct)}`

/** Nawias kafelka „Pozostałe”: wpłaty i zysk do wpłat, gdy wszystkie rachunki mają wynik; inaczej dla ilu są znane. */
const restBracket = (x: RestTile) => x.covered === x.accounts.length ? `wpłaty ${zl0(x.netInvested)} · ${pc(x.profitPct)}` : x.covered ? `wpłaty znane dla ${x.covered} z ${x.accounts.length}` : 'wpłaty nieznane'
/** Kwota w tabeli: z groszami, a na najwęższych ekranach (do 360 px) w pełnych złotych – żeby kolumna „Zysk” mieściła się bez przewijania. */
const amt = (full: string, short: string) => <><span className="amt-full">{full}</span><span className="amt-short">{short}</span></>
const smallPct = `${Math.round(SMALL_SHARE * 100)}%`
const accountsPl = (n: number) => `${n} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'rachunki' : 'rachunków'}`

export function AccountsMap({ m, keep }: { m: Model; keep: (a: string) => boolean }) {
  // liczone raz na model i zakres, nie przy każdym renderze pulpitu
  const scope = [...m.accounts.keys()].filter(keep).join('\n')
  const o = useMemo(() => accountRows({ ...m, accounts: m.accounts.values() }, keep), [m, scope])
  const [open, setOpen] = useState<string | null>(null)
  const [hl, setHl] = useState<string[]>([])
  const body = useRef<HTMLTableSectionElement>(null)
  const srt = useSort(o.rows, { rachunek: r => r.name, rodzaj: r => r.kind, wartosc: r => r.value, wplaty: r => r.netInvested, zysk: r => r.profit, pct: r => r.profitPct, xirr: r => r.xirr, udzial: r => r.share })
  if (o.rows.length < 2) return null
  // rachunki o udziale poniżej progu są na mapie jednym kafelkiem „Pozostałe”; tabela niżej pokazuje wszystkie
  const { tiles, rest } = mapTiles(o.rows)
  const sized = tileWeights([...tiles.map(r => r.value), ...(rest ? [rest.value] : [])])
  const rects = squarify(sized.weights, 100, 100, rest ? tiles.length : undefined) // „Pozostałe” zawsze w prawym dolnym rogu
  // kafelek działa jak przycisk także z klawiatury
  const key = (accounts: string[]) => (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); show(accounts) } }
  const show = (accounts: string[]) => { // przewinięcie raz, na kliknięcie – bez efektu zależnego od danych
    setHl(accounts)
    body.current?.querySelector(`#${CSS.escape(rowId(accounts[0]))}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  const t = o.total, part = t.covered < t.count
  const about = `Rachunki według wartości: ${[...tiles.map(r => `${r.name} ${zl0(r.value)} (${bracket(r)})`), ...(rest ? [`Pozostałe, ${accountsPl(rest.accounts.length)} o udziale poniżej ${smallPct}: ${zl0(rest.value)} (${restBracket(rest)})`] : [])].join('; ')}.`
  return (
    <div className="card" id="mapa-rachunkow"><h3>Mapa rachunków</h3>
      <p className="small muted" style={{ marginTop: 0 }}>Wartość rachunku (z gotówką), od początku historii.</p>
      {(tiles.length > 0 || rest) && <div className="treemap acc" role="group" aria-label={about}>
        {tiles.map((r, i) => { const q = rects[i], small = q.w * q.h < 600, k = r.profitPct === null ? 0 : Math.min(1, Math.abs(r.profitPct) / 50), c = r.status === 'ok' ? tone(r.profit) : 'none'; return (
          <div key={r.account} data-account={r.name} className={`tile ${c}${k > 0.45 && c !== 'none' ? ' strong' : ''}`} onClick={() => show([r.account])} role="button" tabIndex={0} onKeyDown={key([r.account])}
            style={{ left: `${q.x}%`, top: `${q.y}%`, width: `${q.w}%`, height: `${q.h}%`, cursor: 'pointer', ['--k' as any]: (0.12 + 0.88 * k).toFixed(2) }}
            title={`${r.name}: ${r.missingPrices ? 'co najmniej ' : ''}${zl(r.value)} (${bracket(r)})${r.pending ? `, ${signed(r.pending, zl0)} czeka na nowszą wycenę` : ''}`}>
            <b>{r.name}</b>
            {!small && <>
              <span className="num">{r.missingPrices ? '≥ ' : ''}{zl0(r.value)}</span>
              {r.currency && r.valueCcy !== null && <span className="num small">= {inCcy(r.valueCcy, r.currency)}</span>}
              <span className="num small">({bracket(r)})</span>
              {r.status === 'unknown' && <a className="small" href="#wplaty-bez-historii" onClick={e => e.stopPropagation()}>{r.gap.length ? 'Potwierdź wpłaty ›' : 'Uzupełnij wpłaty ›'}</a>}
              {r.pending !== 0 && <span className="num small">{signed(r.pending, zl0)} czeka na nowszą wycenę</span>}
            </>}
          </div>) })}
        {rest && (() => { const q = rects[tiles.length], small = q.w * q.h < 600, all = rest.covered === rest.accounts.length, c = all ? tone(rest.profit) : 'none', k = rest.profitPct === null ? 0 : Math.min(1, Math.abs(rest.profitPct) / 50); return (
          <div key="pozostale" id="mapa-pozostale" data-account="Pozostałe" className={`tile ${c}${k > 0.45 && c !== 'none' ? ' strong' : ''}`} onClick={() => show(rest.accounts.map(r => r.account))} role="button" tabIndex={0} onKeyDown={key(rest.accounts.map(r => r.account))}
            style={{ left: `${q.x}%`, top: `${q.y}%`, width: `${q.w}%`, height: `${q.h}%`, cursor: 'pointer', ['--k' as any]: (0.12 + 0.88 * k).toFixed(2) }}
            title={`Pozostałe (${accountsPl(rest.accounts.length)} o udziale poniżej ${smallPct}): ${rest.accounts.map(r => `${r.name} ${zl(r.value)}`).join(', ')}. Razem ${rest.missingPrices ? 'co najmniej ' : ''}${zl(rest.value)} (${restBracket(rest)})`}>
            <b>Pozostałe ({rest.accounts.length})</b>
            {!small && <>
              <span className="num">{rest.missingPrices ? '≥ ' : ''}{zl0(rest.value)}</span>
              <span className="num small">({restBracket(rest)})</span>
            </>}
          </div>) })()}
      </div>}
      <div className="scroll"><table className="t small acc-table"><thead><tr>
        {srt.th('rachunek', 'Rachunek', 'l')}{srt.th('rodzaj', 'Rodzaj', 'l wide')}{srt.th('wartosc', 'Wartość')}{srt.th('wplaty', 'Wpłaty netto', 'mid')}{srt.th('zysk', 'Zysk')}{srt.th('pct', 'Zysk do wpłat', 'wide')}{srt.th('xirr', 'Stopa roczna (XIRR)', 'wide', 'Roczna stopa zwrotu z uwzględnieniem terminów wpłat')}{srt.th('udzial', 'Udział', 'wide')}</tr></thead>
        <tbody ref={body}>{srt.rows.map(r => { const ok = r.status === 'ok', on = open === r.account
          const xirr = !ok ? '—' : r.xirr !== null ? pc(r.xirr * 100) : r.undated ? '— (brak dat)' : '—'
          const share = (r.share * 100).toFixed(1).replace('.', ',') + '%'
          return [
            <tr key={r.account} id={rowId(r.account)} className={hl.includes(r.account) ? 'acc-hl' : ''}>
              <td className="l"><button type="button" className="acc-more" aria-expanded={on} onClick={() => setOpen(on ? null : r.account)}>{r.name}</button>
                {r.status === 'unknown' && <div className="small muted">{unknownWhy(r)} · <a href={!r.gap.length && r.uncosted ? '#sprzedaz-bez-zakupu' : '#wplaty-bez-historii'}>{r.gap.length ? 'potwierdź' : 'uzupełnij'} ›</a></div>}
                {r.status === 'incomplete' && <div className="small muted"><a href="#brakujace-ceny">bez ceny {r.missingPrices} poz. ›</a></div>}
                {r.pending !== 0 && <div className="small muted">{signed(r.pending, zl)} czeka na nowszą wycenę</div>}</td>
              <td className="l wide">{r.kind}</td>
              <td className="r num">{r.missingPrices ? '≥ ' : ''}{amt(zl(r.value), zl0(r.value))}{r.currency && r.valueCcy !== null && <div className="small muted">= {inCcy(r.valueCcy, r.currency)}</div>}</td>
              <td className="r num mid">{ok ? amt(zl(r.netInvested!), zl0(r.netInvested!)) : '—'}</td>
              <td className={'r num ' + cls(r.profit)}>{ok ? amt(signed(r.profit!, zl), signed(r.profit!, zl0)) : '—'}{ok && <div className="small narrow">{pc(r.profitPct)}</div>}</td>
              <td className={'r num wide ' + cls(r.profitPct)}>{pc(r.profitPct)}</td>
              <td className="r num wide">{xirr}</td>
              <td className="r num wide">{share}</td>
            </tr>,
            on && <tr key={r.account + '+'} className="narrow-row"><td colSpan={8} className="l small">Rodzaj: {r.kind} · <span className="xs">Wpłaty netto: {ok ? zl(r.netInvested!) : '—'} · </span>Zysk do wpłat: {pc(r.profitPct)} · Stopa roczna (XIRR): {xirr} · Udział: {share}</td></tr>,
          ] })}</tbody>
        <tfoot><tr><th className="l">Razem{part && <div className="small muted" style={{ fontWeight: 400 }}>wpłaty i zysk: objęte wynikiem {t.covered} z {t.count}</div>}</th><th className="wide" />
          <th className="r num">{t.missingPrices ? '≥ ' : ''}{amt(zl(t.value), zl0(t.value))}</th><th className="r num mid">{t.covered ? amt(zl(t.netInvested), zl0(t.netInvested)) : '—'}</th>
          <th className={'r num ' + cls(t.covered ? t.profit : null)}>{t.covered ? amt(signed(t.profit, zl), signed(t.profit, zl0)) : '—'}{t.covered > 0 && <div className="small narrow">{pc(t.profitPct)}</div>}</th>
          <th className={'r num wide ' + cls(t.profitPct)}>{pc(t.profitPct)}</th><th className="r num wide">{t.covered && t.xirr !== null ? pc(t.xirr * 100) : '—'}</th><th className="r num wide">100%</th></tr></tfoot>
      </table></div>
      <p className="small muted">{rest && <>Rachunki o udziale poniżej {smallPct} są na mapie jednym kafelkiem „Pozostałe”; tabela pokazuje każdy osobno. </>}Pole = wartość rachunku{sized.raised ? ' (najmniejsze kafelki są powiększone do czytelnego minimum)' : ''}. W nawiasie wpłaty netto (wpłaty minus wypłaty) i zysk do wpłat = zysk ÷ wpłaty netto; to nie jest stopa roczna – tę pokazuje tylko XIRR w tabeli. Zielony zysk, czerwony strata, szary: brak wyniku (nieznane albo niepotwierdzone wpłaty, brak ceny).</p>
    </div>)
}
