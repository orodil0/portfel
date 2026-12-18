import { useState } from 'react'
import { date as dayPl } from '../fmt'
import { applySplitCash, type Model } from '../model'
import { splitCashFields } from '../core/validate'
import { SPLIT_CASH_TYPES } from '../core/splitCashFix'
import { TX_PL, type Tx, type TxType } from '../core/types'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num = (v: string) => { const x = +v.replace(',', '.').replace(/[\s\u00a0]/g, ''); return v.trim() === '' || !isFinite(x) ? null : x }
const ratio = (q: number) => q >= 1 ? `1 : ${+q.toFixed(4)}` : `${+(1 / q).toFixed(4)} : 1`

/** Jedna operacja „Podział” z wartościami, których podział nie ma: pełne dane, wybór użytkownika i podgląd skutku przed zapisem. */
function Row({ t, label }: { t: Tx; label: string }) {
  const fields = splitCashFields(t as unknown as Record<string, unknown>)
  const [kind, setKind] = useState<'' | 'none' | TxType>('')
  const [amount, setAmount] = useState(() => String(t.amount || '').replace('.', ','))
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const day = dayPl((t.at ?? t.date).slice(0, 10)), a = num(amount)
  const cash = kind !== '' && kind !== 'none'
  const ready = kind === 'none' || (cash && a !== null && a !== 0)
  const save = async () => {
    setBusy(true); setMsg(null)
    try { await applySplitCash(t.id!, { type: cash ? kind as TxType : null, amount: a ?? 0 }) }
    catch (e: any) { setMsg(String(e?.message ?? e)); setBusy(false) }
  }
  return (
    <div className="held" style={{ marginBottom: 8 }}>
      <div><b>{t.symbol ?? '—'}</b> · podział {ratio(t.quantity)} · {day} · {label}</div>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Pole</th><th>Wartość</th><th className="l">Waluta</th></tr></thead><tbody>
        {fields.map(f => <tr key={f.field}><td className="l">{f.label}</td><td className="r">{n2(f.value)}</td><td className="l">{t.currency}</td></tr>)}
      </tbody></table></div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
        <label>Co to było?
          <select aria-label={`Rodzaj operacji dla podziału ${t.symbol ?? ''} z ${day}`} value={kind} onChange={e => setKind(e.target.value as any)} disabled={busy}>
            <option value="">— wybierz —</option>
            <option value="none">Nic – to nie była operacja pieniężna</option>
            {SPLIT_CASH_TYPES.map(x => <option key={x} value={x}>Osobna operacja: {TX_PL[x]}</option>)}
          </select></label>
        {cash && <label>Kwota w {t.currency} (wypłata, opłata i podatek ze znakiem minus)
          <input type="text" inputMode="decimal" aria-label={`Kwota operacji dla podziału ${t.symbol ?? ''} z ${day}`} value={amount} onChange={e => setAmount(e.target.value)} disabled={busy} style={{ width: 120 }} /></label>}
        <button className="primary" onClick={save} disabled={!ready || busy}>Zapisz rozdzielenie</button>
      </div>
      {kind !== '' && <p className="small">Po zapisie: podział {t.symbol} {ratio(t.quantity)} z {day} zostaje bez kwoty, ceny i prowizji (pierwotne wartości trafią do jego notatki).{' '}
        {kind === 'none' ? 'Żadna operacja pieniężna nie powstanie; saldo gotówki i wynik się nie zmienią.'
          : a !== null && a !== 0 ? <>Powstanie nowa operacja „{TX_PL[kind as TxType]}” {n2(a)} {t.currency} z {day} na rachunku {label}; saldo gotówki zmieni się o {a > 0 ? '+' : '−'}{n2(Math.abs(a))} {t.currency}.</>
          : 'Podaj kwotę operacji.'}{' '}Rozdzielenia nie da się powtórzyć dla tego samego wpisu; nową operację możesz potem edytować albo usunąć w Transakcjach.</p>}
      {msg && <p className="small warn">⚠ {msg}</p>}
    </div>
  )
}

/** #107: stare podziały z kwotą – trwała informacja przy wartości portfela, pełna lista bez limitu i rozdzielenie za decyzją użytkownika. */
export function SplitCashCard({ m, keep }: { m: Model; keep: (account: string) => boolean }) {
  const rows = m.tx.filter(t => keep(t.account) && t.id !== undefined && splitCashFields(t as unknown as Record<string, unknown>).length > 0).sort((a, b) => a.date.localeCompare(b.date))
  if (!rows.length) return null
  return (
    <div className="card warn" id="podzialy-z-kwota"><h3>Podziały z kwotą pominięte w wyliczeniach ({rows.length})</h3>
      <p className="small">{rows.length === 1 ? 'Jedna operacja „Podział” ma' : `${rows.length} operacji „Podział” ma`} wpisaną kwotę, cenę albo prowizję. Podział zmienia tylko liczbę sztuk, więc te wartości nie wchodzą do salda gotówki, wartości portfela ani wyniku – dlatego liczby mogą różnić się od wcześniejszych. Jeśli za wpisem stała prawdziwa operacja pieniężna (np. wypłata za ułamki akcji), rozdziel go poniżej: rodzaj i kwotę operacji wskazujesz Ty, aplikacja niczego nie tworzy sama.</p>
      {rows.map(t => <Row key={t.id} t={t} label={m.engine.label(t.account)} />)}
    </div>
  )
}
