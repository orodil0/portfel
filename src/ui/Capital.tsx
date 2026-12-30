import { useState } from 'react'
import { updateMeta, setMetaEntry } from '../db'
import { date, zl } from '../fmt'
import type { Model } from '../model'
import { capitalConflicts, capitalOf, confirmCapital, coverage, entryLabel, type CapitalEntry, type CapitalFlows } from '../core/capital'
import { limitFor, WRAPPED, type ManualPaid } from '../core/wrappers'
import type { Wrapper } from '../core/types'
import { performance } from '../core/performance'
import { localDay } from '../core/day'

const num = (v: string) => { const x = +v.replace(',', '.').replace(/\s/g, ''); return v.trim() === '' || !isFinite(x) ? null : x }
/** Zmiana liczona od wpisów w bazie, nie od tych na ekranie (#310). */
const save = (account: string, change: (cur: CapitalEntry[]) => CapitalEntry[]) => updateMeta<CapitalFlows>('capitalFlows', {}, all => {
  const next = { ...all }, entries = change(all[account] ?? [])
  if (entries.length) next[account] = entries; else delete next[account]
  return next
})
/** Zapis albo wycofanie potwierdzenia kompletności wpłat rachunku (#93 etap 2). Potwierdzane są wpisy, które były na ekranie. */
const confirm = (account: string, entries: CapitalEntry[] | null, through = '') =>
  setMetaEntry('capitalConfirmed', account, entries ? confirmCapital(entries, through, new Date().toISOString()) : undefined)
const order = (e: CapitalEntry[]) => [...e].sort((a, b) => a.when.localeCompare(b.when))

/**
 * #93: wpłaty i wypłaty na rachunkach znanych tylko z raportów. Wpis zmienia wyłącznie kapitał (podstawę wyniku),
 * nigdy wycenę ani saldo gotówki. Po zaimportowaniu historii operacji rachunku wpisy przestają być używane.
 */
export function CapitalCard({ m, keep, manual, jdg }: { m: Model; keep: (a: string) => boolean; manual: ManualPaid; jdg: boolean }) {
  const today = localDay()
  const reports = m.reports.filter(r => keep(r.account))
  const withTx = new Set(m.tx.map(t => t.account))
  const stale = Object.keys(m.capital).filter(a => keep(a) && withTx.has(a) && m.capital[a]?.length)
  const [form, setForm] = useState<Record<string, { mode: CapitalEntry['mode']; when: string; amount: string; out: boolean }>>({})
  const [err, setErr] = useState<Record<string, string>>({})
  if (!reports.length && !stale.length) return null
  return (
    <div className="card" id="wplaty-bez-historii"><h3>Wpłaty na rachunki bez historii</h3>
      <p className="small muted">Rachunek znany tylko z raportów brokera ma wycenę, ale nie ma wpłat – dlatego nie wchodzi do wyniku. Wpisz tu, ile na niego wpłaciłeś i wypłaciłeś.
        <b data-entry-effect>Wpłaty na rachunki bez historii zmieniają tylko wynik</b> – limitu IKE/IKZE ani salda nie ruszają.
        Wpis zmienia tylko kapitał, od którego liczę wynik; wycena i gotówka z raportu zostają bez zmian. Suma albo kwoty roczne wystarczą do wyniku w złotych; stopa zwrotu w czasie i XIRR wymagają operacji z datami.</p>
      {reports.map(r => {
        const a = r.account, entries = order(m.capital[a] ?? []), conf = m.capitalConfirmed[a], cov = coverage(entries, r.asOf, conf), c = cov.capital, day = r.asOf.slice(0, 10)
        // potwierdzenie ważne = rachunek w wyniku; inaczej pokazujemy, co potwierdzić (stare wpisy są niepotwierdzone do decyzji)
        const confirmedNow = !!conf && cov.ok, canConfirm = !cov.ok && (entries.length === 0 || coverage(entries, r.asOf, confirmCapital(entries, day, '')).ok)
        const f = form[a] ?? { mode: 'year' as const, when: String(new Date().getFullYear()), amount: '', out: false }
        const set = (x: Partial<typeof f>) => { setForm({ ...form, [a]: { ...f, ...x } }); setErr({ ...err, [a]: '' }) }
        const w = m.engine.wrapper(a) as Wrapper
        const wrapped = WRAPPED.includes(w)
        const p = performance(m.engine, m.tx, m.holdings, m.fx, x => x === a, undefined, m.reports, m.capital, m.capitalConfirmed)
        const add = async (e: CapitalEntry) => {
          let bad: string | undefined
          await save(a, cur => { bad = capitalConflicts(cur, e, today)[0]; return bad ? cur : [...cur, e] })
          if (bad) setErr({ ...err, [a]: bad })
          return !bad
        }
        const submit = async () => {
          const v = num(f.amount)
          if (v === null || v <= 0) { setErr({ ...err, [a]: 'Podaj kwotę większą od zera.' }); return }
          if (await add({ mode: f.mode, when: f.when.trim(), amount: Math.round((f.out ? -v : v) * 100) / 100 })) setForm({ ...form, [a]: { ...f, amount: '' } })
        }
        const limit = wrapped && f.mode === 'year' && /^\d{4}$/.test(f.when) ? limitFor(w, +f.when, jdg) : null
        // kwoty wpisane w licznikach limitów IKE/IKZE/OKI dotyczą rodzaju konta, nie rachunku – przenosimy je dopiero po kliknięciu
        const fromLimits = wrapped ? Object.entries(manual).filter(([k, v]) => k.startsWith(w + '|') && v > 0).map(([k, v]) => ({ year: k.split('|')[1], amount: v }))
          .filter(x => !capitalConflicts(entries, { mode: 'year', when: x.year, amount: x.amount }, today).length) : []
        const sameWrapper = reports.filter(x => m.engine.wrapper(x.account) === w).length + [...withTx].filter(x => m.engine.wrapper(x) === w).length
        return (
          <div key={a} style={{ marginTop: 12 }}>
            <div className="row"><b>{m.engine.label(a)} · {w}</b><span className="small muted">wycena {zl(p.endValue)}</span></div>
            {entries.length > 0 && <div className="scroll"><table className="t small"><thead><tr><th className="l">Okres</th><th>Kwota</th><th></th></tr></thead><tbody>
              {entries.map((e, i) => <tr key={i}><td className="l">{entryLabel(e)}</td><td className="r">{e.amount > 0 ? 'wpłata ' : 'wypłata '}{zl(Math.abs(e.amount))}</td>
                <td className="r"><button className="link" onClick={() => save(a, cur => { const at = cur.findIndex(x => JSON.stringify(x) === JSON.stringify(e)); return cur.filter((_, j) => j !== at) })}>Usuń</button></td></tr>)}
            </tbody></table></div>}
            {c ? <p className="small">Wpłaty minus wypłaty: <b>{zl(c.net)}</b> · wynik rachunku: <b className={p.incomplete || p.uncosted ? '' : p.result >= 0 ? 'pos' : 'neg'}>{p.incomplete ? '— (pozycja bez ceny)' : p.uncosted ? '— (sprzedaż bez zakupu w historii)' : zl(p.result)}</b>
              {!c.dated && <span className="muted"> · bez dat operacji: wynik w złotych tak, stopa zwrotu w czasie i XIRR nie</span>}
              {c.through < r.asOf.slice(0, 10) && c.dated === false && <span className="muted"> · wpisy sięgają {c.through.split('-').reverse().join('.')} – późniejsze wpłaty dopisz osobno</span>}</p>
              : cov.missing.length ? <p className="small warn" data-gap={a}><b>Rachunek poza wynikiem</b> – wycena ({zl(p.endValue)}) wchodzi do wartości portfela, ale nie liczę z niej zysku ani straty: {cov.missing.join('; ')}.</p>
              : <p className="small warn">Brak wpisów – rachunek jest poza wynikiem.</p>}
            {confirmedNow && <p className="small" data-confirmed={a}>{conf!.zero ? `Potwierdzono: do ${date(conf!.through)} nie było wpłat ani wypłat (kapitał 0 zł)` : `Kompletność wpisów potwierdzona do ${date(conf!.through)}`} · {date(conf!.at)}. <button className="link" onClick={() => confirm(a, null)}>Cofnij potwierdzenie</button></p>}
            {canConfirm && (entries.length > 0
              ? <p className="small"><button data-confirm={a} onClick={() => confirm(a, entries, day)}>Potwierdzam: to wszystkie wpłaty i wypłaty od założenia rachunku do {date(day)}</button> Bez potwierdzenia rachunek zostaje poza wynikiem – pojedynczy wpis nie dowodzi, że nie było innych wpłat. Późniejsza zmiana wpisów albo nowsza wycena wymaga ponownego potwierdzenia.</p>
              : <p className="small"><button className="link" data-confirm-zero={a} onClick={() => confirm(a, [], day)}>Na ten rachunek nie było żadnych wpłat ani wypłat do {date(day)} (kapitał 0 zł)</button> – po potwierdzeniu cała wycena ({zl(p.endValue)}) policzy się jako wynik.</p>)}
            {p.pendingCapital.length > 0 && <p className="small warn">Ostatnia wycena tego rachunku jest z {date(r.asOf)}, a {p.pendingCapital.length === 1 ? 'wpis' : 'wpisy'} z {p.pendingCapital.map(f => `${date(f.date)} (${f.amount > 0 ? 'wpłata' : 'wypłata'} ${zl(Math.abs(f.amount))})`).join(', ')} {p.pendingCapital.length === 1 ? 'jest późniejszy' : 'są późniejsze'}. Wycena jeszcze {p.pendingCapital.length === 1 ? 'go' : 'ich'} nie obejmuje, więc do czasu nowszego stanu rachunku nie {p.pendingCapital.length === 1 ? 'wchodzi' : 'wchodzą'} do wyniku ani stopy zwrotu.</p>}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
              <select aria-label="Rodzaj wpisu" value={f.mode} style={{ width: 'auto' }} onChange={e => { const mode = e.target.value as CapitalEntry['mode']; set({ mode, when: mode === 'year' ? String(new Date().getFullYear()) : today }) }}>
                <option value="year">kwota za rok</option><option value="day">operacja z datą</option><option value="upto">suma do dnia</option></select>
              {f.mode === 'year' ? <input aria-label="Rok" inputMode="numeric" style={{ width: 80 }} value={f.when} onChange={e => set({ when: e.target.value })} />
                : <input aria-label="Data" type="date" max={today} style={{ width: 'auto' }} value={f.when} onChange={e => set({ when: e.target.value })} />}
              <select aria-label="Kierunek" value={f.out ? 'out' : 'in'} style={{ width: 'auto' }} onChange={e => set({ out: e.target.value === 'out' })}><option value="in">wpłata</option><option value="out">wypłata</option></select>
              <input aria-label="Kwota w zł" inputMode="decimal" placeholder="kwota zł" style={{ width: 120 }} value={f.amount} onChange={e => set({ amount: e.target.value })} />
              <button onClick={submit}>Dodaj</button>
              {limit !== null && !f.out && <button className="link" title="Wstawia kwotę limitu; zapis dopiero po „Dodaj”" onClick={() => set({ amount: String(limit).replace('.', ',') })}>pełny limit {w} {f.when}: {zl(limit)}</button>}
            </div>
            {err[a] && <p className="small warn">⚠ {err[a]}</p>}
            {fromLimits.length > 0 && <p className="small">W licznikach limitów {w} masz wpisane kwoty za {fromLimits.map(x => x.year).join(', ')}{sameWrapper > 1 && ` (masz kilka rachunków ${w} – przenieś je tylko wtedy, gdy dotyczą tego rachunku)`}.{' '}
              <button className="link" onClick={() => save(a, cur => fromLimits.reduce((list, x) => { const e = { mode: 'year' as const, when: x.year, amount: x.amount }; return capitalConflicts(list, e, today).length ? list : [...list, e] }, cur))}>Przypisz je do tego rachunku</button></p>}
          </div>)
      })}
      {stale.map(a => { const c = capitalOf(m.capital[a])!; const imp = performance(m.engine, m.tx, m.holdings, m.fx, x => x === a, undefined, m.reports)
        return <p key={a} className="small warn">{m.engine.label(a)} ma już zaimportowaną historię operacji, więc wynik liczę z niej (wpłaty minus wypłaty z importu: {zl(imp.deposits + imp.withdrawals)}), a wpisane ręcznie {zl(c.net)} pomijam – nic nie jest liczone dwa razy.
          Jeśli import nie obejmuje całego okresu, dodaj brakujące wpłaty jako operacje. <button className="link" onClick={() => save(a, () => [])}>Usuń ręczne wpisy</button></p> })}
    </div>)
}
