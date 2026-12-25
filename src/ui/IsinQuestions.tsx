/** #68: pytanie, czy dwa ISIN pod jednym symbolem to ten sam papier. */
import { db } from '../db'
import { loadIsinQuestions, saveIsinAnswer, useLive } from '../model'
import type { IsinQuestion } from '../core/isinQuestions'
import { symLabel } from '../core/assetId'
import { date } from '../fmt'

export function IsinQuestions({ answered }: { answered?: boolean }) {
  const rows = useLive(async () => { await Promise.all([db.tx.count(), db.snapshots.count(), db.meta.get('instruments'), db.meta.get('instrumentAnswers'), db.meta.get('txEdits')]); return loadIsinQuestions() })
  const open = rows?.filter(q => q.pending) ?? [], done = answered ? rows?.filter(q => !q.pending) ?? [] : []
  if (!open.length && !done.length) return null
  const from = (q: IsinQuestion) => <ul className="small">{q.sources.map(s => <li key={s.isin}>{s.isin} – w plikach domu {s.broker}, {date(s.day)}</li>)}</ul>
  return (<>
    {open.length > 0 && <div className="card warn" id="pytanie-o-isin"><h3>Ten sam papier? ({open.length})</h3>
      <p className="small">Pod jednym symbolem były dwa różne numery ISIN. Spółka mogła zmienić ISIN (ten sam papier) albo symbol oznaczał dwa różne papiery. Do czasu odpowiedzi wycena i wyniki się nie zmieniają.</p>
      {open.map(q => <div key={q.symbol} data-isin={q.symbol}>
        <p><b>{symLabel(q.symbol)}</b></p>{from(q)}
        <p className="small">„To dwa różne papiery”: wspólna cena i notowania tego symbolu zostaną wstrzymane, a cenę podasz osobno dla każdego rachunku. Odpowiedź można później zmienić w zakładce Więcej, przy cenach.</p>
        <button onClick={() => saveIsinAnswer(q, false)}>To ten sam papier</button>{' '}
        <button onClick={() => saveIsinAnswer(q, true)}>To dwa różne papiery</button>
      </div>)}
    </div>}
    {done.length > 0 && <details className="small" id="odpowiedzi-o-isin"><summary>Twoje odpowiedzi o numerach ISIN ({done.length})</summary>
      {done.map(q => <div key={q.symbol} data-isin={q.symbol}>
        <p><b>{symLabel(q.symbol)}</b>: {q.different ? 'dwa różne papiery – wspólna cena wstrzymana' : 'ten sam papier'}</p>{from(q)}
        <button onClick={() => saveIsinAnswer(q, !q.different)}>{q.different ? 'Zmień: to ten sam papier' : 'Zmień: to dwa różne papiery'}</button>
      </div>)}
    </details>}
  </>)
}
