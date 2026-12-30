/** #314: Pulpit – stan rachunku starszy niż już wczytany raport. Tylko ostrzeżenie; poprawia go ponowne wczytanie raportu. */
import { db, getMeta } from '../db'
import { useLive, type Model } from '../model'
import { JOURNAL_KEY, type Journal } from '../core/importJournal'
import { readRegistry } from '../brokers/instruments'
import { staleStates } from '../core/staleState'
import { date } from '../fmt'

export function StaleStateNote({ m, keep }: { m: Model; keep: (account: string) => boolean }) {
  const rows = useLive(async () => staleStates(await db.snapshots.toArray(), (await getMeta<Journal>(JOURNAL_KEY, { seq: 0, entries: [] })).entries, await readRegistry()))
    ?.filter(r => keep(r.account))
  if (!rows?.length) return null
  return <div className="card warn small" id="stan-starszy-niz-raport">
    {rows.map(r => <p key={r.account} data-stale-state={r.account}>⚠ <b>{m.engine.label(r.account)}</b>: stan rachunku jest z {date(r.have)}, choć wczytany był już raport z {date(r.day)}. Wartość i zysk mogą być błędne – wczytaj ponownie raport z {date(r.day)}.</p>)}
  </div>
}
