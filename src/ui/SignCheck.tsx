import { useState } from 'react'
import { db, getMeta, setMeta } from '../db'
import { date as dayPl } from '../fmt'
import { useLive, type Model } from '../model'
import { REFUNDABLE, signKey, signSuspects } from '../core/validate'
import { TX_PL, type Tx } from '../core/types'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const SOURCE_PL: Record<string, string> = { manual: 'wpis ręczny', csv: 'plik CSV' }

/**
 * A01: wpisy sprzed wprowadzenia reguły znaku (wypłata na plus liczyła się jak wpłata). Aplikacja niczego nie odwraca sama –
 * każdy wpis użytkownik poprawia albo potwierdza; potwierdzone znikają z listy na stałe (meta 'signOk', w kopii zapasowej).
 */
export function SignCheckCard({ m, keep }: { m: Model; keep: (account: string) => boolean }) {
  const ok = useLive(() => getMeta<string[]>('signOk', []))
  const [msg, setMsg] = useState<string | null>(null)
  if (!ok) return null
  const rows = signSuspects(m.tx.filter(t => keep(t.account)), ok).sort((a, b) => a.date.localeCompare(b.date))
  if (!rows.length) return null
  const confirm = async (t: Tx) => setMeta('signOk', [...new Set([...(await getMeta<string[]>('signOk', [])), signKey(t)])])
  const flip = async (t: Tx) => {
    setMsg(null)
    try { await db.tx.update(t.id!, { amount: -t.amount }) } catch (e: any) { setMsg(String(e?.message ?? e)) }
  }
  return (
    <div className="card warn" id="znak-kwoty"><h3>Kwoty o znaku niezgodnym z rodzajem operacji ({rows.length})</h3>
      <p className="small">Wypłata, opłata i podatek zmniejszają gotówkę, więc mają kwotę ujemną; wpłata dodatnią. {rows.length === 1 ? 'Ten wpis ma' : 'Te wpisy mają'} znak odwrotny i {rows.length === 1 ? 'jest liczony' : 'są liczone'} tak, jak {rows.length === 1 ? 'został zapisany' : 'zostały zapisane'} – np. wypłata na plus zwiększa gotówkę i wpłaty netto. Popraw znak albo potwierdź, że zapis jest prawidłowy.</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Data</th><th className="l">Rachunek</th><th className="l">Rodzaj</th><th>Kwota</th><th className="l">Źródło</th><th></th></tr></thead><tbody>
        {rows.map(t => { const day = dayPl((t.at ?? t.date).slice(0, 10)), what = `${TX_PL[t.type]} z ${day}`; return (
          <tr key={t.id}><td className="l">{day}</td><td className="l">{m.engine.label(t.account)}</td><td className="l">{TX_PL[t.type]}{t.note && <div className="muted">{t.note}</div>}</td>
            <td className="r">{n2(t.amount)} {t.currency}</td><td className="l">{SOURCE_PL[t.source] ?? t.source}</td>
            <td><button className="small primary" aria-label={`Popraw znak: ${what}`} onClick={() => flip(t)}>Popraw na {n2(-t.amount)}</button>{' '}
              <button className="small" aria-label={`Zostaw bez zmian: ${what}`} onClick={() => confirm(t)}>{REFUNDABLE.includes(t.type) ? 'To zwrot – zostaw' : 'Zostaw'}</button></td></tr>) })}
      </tbody></table></div>
      {msg && <p className="small warn">⚠ {msg}</p>}
    </div>
  )
}
