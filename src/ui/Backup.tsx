import { useEffect, useState } from 'react'
import { getBackupStatus, getMeta, persistStorage, setMeta } from '../db'
import { useLive } from '../model'
import { PERSIST_PL, SNOOZE_DAYS, changesPl, daysPl, type BackupStatus, type PersistState } from '../core/backupState'

type Status = BackupStatus & { at: string | null }
const when = (iso: string) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Stan kopii liczony po każdym przeliczeniu danych (`dep`) i po każdej kopii – z krótkim opóźnieniem, poza rysowaniem ekranu. */
export function useBackupStatus(dep: unknown): Status | null {
  const mark = useLive(() => Promise.all([getMeta('lastBackup', null), getMeta('backupSnooze', null)]).then(x => JSON.stringify(x)))
  const [s, setS] = useState<Status | null>(null)
  useEffect(() => {
    let off = false
    const t = setTimeout(() => { getBackupStatus().then(x => { if (!off) setS(x) }).catch(() => {}) }, 300)
    return () => { off = true; clearTimeout(t) }
  }, [dep, mark])
  return s
}

const line = (s: Status) => s.never ? 'Na tym urządzeniu nie wykonano jeszcze kopii zapasowej.'
  : `Ostatnia kopia: ${when(s.at!)} (${daysPl(s.days!)}) · ${s.changed ? `${changesPl(s.changes)} od kopii` : 'bez zmian od kopii'}.`

/** A05: przypomnienie o kopii – gdy kopii nie ma, jest stara albo od kopii zaszło dużo zmian (np. po imporcie). */
export function BackupReminder({ dep, onBackup }: { dep: unknown; onBackup: () => Promise<void> }) {
  const s = useBackupStatus(dep)
  const [busy, setBusy] = useState(false)
  if (!s || !s.remind) return null
  const later = () => setMeta('backupSnooze', new Date(Date.now() + SNOOZE_DAYS * 86_400_000).toISOString())
  return (
    <div className="card warn" id="przypomnienie-kopia"><b>Zrób kopię zapasową</b>
      <p className="small">{line(s)} Dane są tylko w tej przeglądarce – plik kopii to jedyne zabezpieczenie przed ich utratą.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
        <button className="primary" disabled={busy} onClick={async () => { setBusy(true); try { await onBackup() } finally { setBusy(false) } }}>Zrób kopię teraz</button>
        <button onClick={later}>Przypomnij za {SNOOZE_DAYS} dni</button></div>
    </div>
  )
}

/** A04: raz na sesję, gdy są już dane, prosimy przeglądarkę o trwałe przechowywanie. */
export function usePersist(hasData: boolean): [PersistState | null, () => void] {
  const [st, setSt] = useState<PersistState | null>(null)
  useEffect(() => { persistStorage(hasData).then(setSt) }, [hasData])
  return [st, () => { persistStorage(true).then(setSt) }]
}

/** Wiersze w karcie „Kopia zapasowa”: data ostatniej kopii, zmiany od kopii i stan trwałego przechowywania. */
export function BackupInfo({ dep, hasData }: { dep: unknown; hasData: boolean }) {
  const s = useBackupStatus(dep)
  const [persist, ask] = usePersist(hasData)
  return (
    <>
      {s && s.hasData && <p className={'small ' + (s.never || s.changed ? 'warn' : 'muted')} id="stan-kopii">{line(s)}</p>}
      {persist && <p className={'small ' + (persist === 'granted' ? 'muted' : 'warn')} id="stan-przechowywania">{PERSIST_PL[persist]}{' '}
        {persist === 'denied' && <button className="small" onClick={ask}>Poproś ponownie</button>}</p>}
    </>
  )
}
