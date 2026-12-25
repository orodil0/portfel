import { BROKER_SOURCE_LABEL } from '../brokers/info'
import { useState } from 'react'
import { useSort } from './sort'
import { db, getMeta, setMeta } from '../db'
import { date as dayPl } from '../fmt'
import { useLive, type Model, type TxEdit } from '../model'
import { signKey, signSuspects, handMark } from '../core/validate'
import { TX_PL, type Tx } from '../core/types'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const SOURCE_PL: Record<string, string> = { manual: 'wpis ręczny', csv: 'plik CSV', ...BROKER_SOURCE_LABEL }

function useSuspects(m: Model, keep: (account: string) => boolean): Tx[] | null {
  const ok = useLive(() => getMeta<string[]>('signOk', []))
  return ok ? signSuspects(m.tx.filter(t => keep(t.account)), ok).sort((a, b) => a.date.localeCompare(b.date)) : null
}

/** Pulpit: jedno zdanie, że wartość może być zniekształcona – lista i decyzje są w zakładce Transakcje. */
export function SignCheckNote({ m, keep }: { m: Model; keep: (account: string) => boolean }) {
  const rows = useSuspects(m, keep)
  if (!rows?.length) return null
  return <div className="card warn small" id="znak-kwoty-info">⚠ {rows.length === 1 ? 'Jedna operacja ma' : `Operacje o nietypowym znaku kwoty: ${rows.length}. Mają`} znak kwoty niezgodny z rodzajem (np. wypłata na plus liczy się jak wpłata), więc gotówka i wynik mogą być zawyżone albo zaniżone. Sprawdź listę w zakładce Transakcje.</div>
}

/**
 * A01: jednorazowa lista wpisów sprzed wprowadzenia reguły znaku. Aplikacja niczego nie odwraca sama – każdy wpis użytkownik
 * odwraca albo potwierdza jako korektę; potwierdzone znikają z listy na stałe (meta 'signOk', w kopii zapasowej).
 */
export function SignCheckCard({ m, keep }: { m: Model; keep: (account: string) => boolean }) {
  const rows = useSuspects(m, keep)
  const [msg, setMsg] = useState<string | null>(null)
  const srt = useSort(rows, { data: t => t.at ?? t.date, rachunek: t => m.engine.label(t.account), rodzaj: t => TX_PL[t.type], kwota: t => t.amount, zrodlo: t => SOURCE_PL[t.source] ?? t.source })
  if (!rows?.length) return null
  const leave = async (t: Tx) => setMeta('signOk', [...new Set([...(await getMeta<string[]>('signOk', [])), signKey(t)])])
  const flip = async (t: Tx) => {
    setMsg(null)
    try {
      // wpis z XTB jest odtwarzany przy imporcie – korekta trzymana osobno przetrwa ponowny import (jak inne poprawki wpisów)
      if (t.source === 'xtb' && t.extId) { const all = await getMeta<Record<string, TxEdit>>('txEdits', {}); await setMeta('txEdits', { ...all, [t.extId]: { ...all[t.extId], amount: -t.amount } }) }
      else await db.tx.update(t.id!, { amount: -t.amount, ...handMark(t) })
    } catch (e: any) { setMsg(String(e?.message ?? e)) }
  }
  return (
    <div className="card warn" id="znak-kwoty"><h3>Operacje o nietypowym znaku ({rows.length})</h3>
      <p className="small">Wypłata, opłata i podatek zmniejszają gotówkę, więc zwykle mają kwotę ujemną; wpłata, dywidenda i odsetki dodatnią. Poniższe wpisy mają znak odwrotny i są liczone tak, jak zostały zapisane – np. wypłata na plus zwiększa gotówkę i wpłaty netto. Odwróć znak albo zostaw wpis, jeśli to zwrot lub korekta.</p>
      <div className="scroll"><table className="t small"><thead><tr>{srt.th('data', 'Data', 'l')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('rodzaj', 'Rodzaj', 'l')}{srt.th('kwota', 'Kwota')}{srt.th('zrodlo', 'Źródło', 'l')}<th></th></tr></thead><tbody>
        {srt.rows.map(t => { const day = dayPl((t.at ?? t.date).slice(0, 10)), what = `${TX_PL[t.type]} z ${day}`; return (
          <tr key={t.id}><td className="l">{day}</td><td className="l">{m.engine.label(t.account)}</td><td className="l">{TX_PL[t.type]}{t.symbol ? ` ${t.symbol}` : ''}{t.note && <div className="muted">{t.note}</div>}</td>
            <td className="r">{n2(t.amount)} {t.currency}</td><td className="l">{SOURCE_PL[t.source] ?? t.source}</td>
            <td><button className="small primary" aria-label={`Odwróć znak: ${what}`} title={`Po zmianie: ${n2(-t.amount)} ${t.currency}`} onClick={() => flip(t)}>Odwróć znak</button>{' '}
              <button className="small" aria-label={`Zostaw, to korekta: ${what}`} onClick={() => leave(t)}>Zostaw, to korekta</button></td></tr>) })}
      </tbody></table></div>
      {msg && <p className="small warn">⚠ {msg}</p>}
    </div>
  )
}
