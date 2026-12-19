import { useEffect, useState } from 'react'
import { confirmBackup, exportWithMark, getMeta, holdBackup, persistStorage, setMeta, sharedBackupStatus, verifyBackupFile } from '../db'
import { OUTCOME_PL, fileDigest, saveFile, type PendingBackup, type SaveEnv, type SaveResult } from '../core/backupSave'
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
    // przypomnienie i karta kopii pytają o to samo – odcisk danych liczony jest raz
    // i dopiero w wolnej chwili przeglądarki (najpóźniej po 2 s): odczyt wszystkich tabel nie konkuruje z rysowaniem i obsługą kliknięć
    const run = () => { if (!off) sharedBackupStatus(dep, mark).then(x => { if (!off) setS(x) }).catch(() => {}) }
    const idle = typeof requestIdleCallback === 'function'
    let h: number | undefined
    const t = setTimeout(() => { if (idle) h = requestIdleCallback(run, { timeout: 2000 }); else run() }, 300)
    return () => { off = true; clearTimeout(t); if (h !== undefined) cancelIdleCallback(h) }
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

/** Zapis w tej przeglądarce: okno „Zapisz jako”, gdy istnieje (potwierdza zapis), inaczej zwykłe pobieranie (bez potwierdzenia). */
const browserEnv = (): SaveEnv => ({
  pick: typeof (window as any).showSaveFilePicker === 'function'
    ? (name: string) => (window as any).showSaveFilePicker({ suggestedName: name, types: [{ description: 'Kopia danych (JSON)', accept: { 'application/json': ['.json'] } }] })
    : undefined,
  anchor: (name, text) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  },
})

const listeners = new Set<(r: SaveResult | null) => void>()
const tell = (r: SaveResult | null) => listeners.forEach(f => f(r))

/**
 * #135: eksport kopii z jawnym wynikiem. Datę ostatniej kopii zmienia tylko potwierdzony zapis;
 * anulowanie i błąd nie zmieniają niczego, a pobranie bez potwierdzenia czeka na wskazanie pliku.
 */
export async function runBackup(prefix = 'portfel', env: SaveEnv = browserEnv()): Promise<SaveResult> {
  const { text, mark } = await exportWithMark()
  const r = await saveFile(`${prefix}_${mark.at.slice(0, 10)}.json`, text, env)
  if (r.outcome === 'saved') await confirmBackup(mark)
  else if (r.outcome === 'unknown') await holdBackup({ name: r.name, fileDigest: fileDigest(text), mark })
  tell(r)
  return r
}

/** Wynik ostatniego eksportu i kopia czekająca na potwierdzenie – widoczne w każdej zakładce. */
export function BackupOutcome() {
  const [last, setLast] = useState<SaveResult | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const pending = useLive(() => getMeta<PendingBackup | null>('backupPending', null))
  useEffect(() => { const f = (r: SaveResult | null) => { setLast(r); setMsg(null) }; listeners.add(f); return () => { listeners.delete(f) } }, [])
  const check = async (file: File | undefined) => {
    if (!file) return
    try {
      const res = await verifyBackupFile(await file.text())
      setLast(null)
      setMsg(res === 'confirmed' ? `Kopia potwierdzona: ${file.name}. Plik zawiera Twoje dane finansowe – trzymaj go w bezpiecznym miejscu.` : res === 'mismatch' ? `Plik ${file.name} nie jest tą kopią – ma inną treść. Wskaż plik pobrany przed chwilą albo wykonaj kopię ponownie.` : 'Żadna kopia nie czeka na potwierdzenie.')
    } catch (e: any) { setMsg(`Nie udało się odczytać pliku: ${String(e?.message ?? e)}`) }
  }
  if (!pending && !last && !msg) return null
  return (
    <div className={'card ' + (pending || last?.outcome === 'error' ? 'warn' : '')} id="wynik-kopii" role="status" data-outcome={pending ? 'unknown' : last?.outcome ?? ''}>
      {pending ? <>
        <b>Kopia niepotwierdzona</b>
        <p className="small">Pobieranie pliku <b>{pending.name}</b> zostało zlecone, ale ta przeglądarka nie potwierdza, czy plik powstał (pobranie mogło zostać zablokowane albo anulowane). Do czasu potwierdzenia data ostatniej kopii się nie zmienia. Sprawdź folder pobranych plików i wskaż ten plik – porównam jego treść z wyeksportowanymi danymi. Plik zawiera Twoje dane finansowe.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
          <label className="btn primary">Wskaż zapisany plik<input type="file" accept=".json,application/json" hidden data-verify onChange={e => { check(e.target.files?.[0]); e.target.value = '' }} /></label>
          <button onClick={() => setMeta('backupPending', null).then(() => { setLast(null); setMsg('Kopia odrzucona. Data ostatniej kopii się nie zmieniła.') })}>Nie mam tego pliku</button></div>
      </> : last && last.outcome !== 'unknown' && !msg && <p className="small" style={{ margin: 0 }}>{OUTCOME_PL[last.outcome](last)}</p>}
      {msg && <p className="small" style={{ marginBottom: 0 }}>{msg}</p>}
      {!pending && <button className="small" aria-label="Zamknij komunikat o kopii" onClick={() => { setLast(null); setMsg(null) }}>Zamknij</button>}
    </div>
  )
}
