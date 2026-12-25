import { useEffect, useLayoutEffect, useState } from 'react'
import { confirmBackup, exportWithMark, getMeta, holdBackup, persistStorage, setMeta, sharedBackupStatus, verifyBackupFile } from '../db'
import { OUTCOME_PL, fileDigest, saveFile, type PendingBackup, type SaveEnv, type SaveResult } from '../core/backupSave'
import { BackupPasswordError, MIN_PASSWORD, decryptBackup, encryptBackup, envelopeProblem, type EncryptedBackup } from '../core/backupCrypto'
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
  const encrypt = useLive(() => getMeta('backupEncrypt', false))
  return (
    <>
      <label className="check small" id="szyfrowanie-kopii"><input type="checkbox" checked={!!encrypt} onChange={e => setMeta('backupEncrypt', e.target.checked)} /> Szyfruj plik kopii hasłem</label>
      <p className="small muted" style={{ marginTop: 0 }}>{encrypt
        ? 'Przy każdym zapisie kopii aplikacja zapyta o hasło. Hasło nie jest nigdzie zapisywane – zapomnianego nie da się odzyskać, a pliku bez hasła nie odczyta nikt.'
        : 'Bez hasła plik kopii da się odczytać każdym edytorem tekstu. Z hasłem można go bezpieczniej trzymać np. w chmurze.'}</p>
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
  // A11: przy włączonym szyfrowaniu najpierw pytanie o hasło; anulowanie pytania = anulowany zapis, nic się nie zmienia
  let password: string | null = null
  if (await getMeta('backupEncrypt', false)) {
    password = await askPassword({ kind: 'save' })
    if (password === null) { const r: SaveResult = { outcome: 'cancelled', name: '' }; tell(r); return r }
  }
  const { text: plain, mark } = await exportWithMark()
  // do pliku trafia tekst zaszyfrowany; odcisk danych i znacznik kopii opisują te same dane co przy kopii bez hasła
  const name = `${prefix}_${mark.at.slice(0, 10)}.json`
  let text = plain
  if (password !== null) {
    // błąd szyfrowania (np. przeglądarka bez Web Crypto poza HTTPS, brak pamięci) to nieudany zapis: kopia nie powstała i trzeba to powiedzieć
    try { text = await encryptBackup(plain, password, mark.at) }
    catch (e: any) { const r: SaveResult = { outcome: 'error', name, message: `szyfrowanie się nie powiodło (${String(e?.message ?? e)})` }; tell(r); return r }
  }
  const r = await saveFile(name, text, env)
  if (r.outcome === 'saved') await confirmBackup(mark)
  else if (r.outcome === 'unknown') await holdBackup({ name: r.name, fileDigest: fileDigest(text), mark })
  tell(r)
  return r
}

/** Pytanie o hasło kopii: przy zapisie (z powtórzeniem i ostrzeżeniem) albo przy odczycie zaszyfrowanego pliku. */
type Ask = { kind: 'save' } | { kind: 'open'; file: EncryptedBackup; name: string }
let asking: { ask: Ask; done: (v: string | null) => void } | null = null
const askListeners = new Set<() => void>()
function askPassword(ask: Ask): Promise<string | null> {
  asking?.done(null)
  return new Promise(res => { asking = { ask, done: v => { asking = null; askListeners.forEach(f => f()); res(v) } }; askListeners.forEach(f => f()) })
}
/**
 * A11: odczyt zaszyfrowanej kopii – pyta o hasło do skutku albo do anulowania. Zwraca odszyfrowany tekst kopii albo null (anulowano).
 * Rzuca błąd, gdy koperta jest w nieznanej wersji albo niepełna.
 */
export async function openEncryptedBackup(file: EncryptedBackup, name: string): Promise<string | null> {
  const bad = envelopeProblem(file)
  if (bad) throw new Error(bad)
  return askPassword({ kind: 'open', file, name })
}

function PasswordDialog() {
  const [, bump] = useState(0)
  const [pw, setPw] = useState(''), [pw2, setPw2] = useState(''), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false), [show, setShow] = useState(false)
  useEffect(() => { const f = () => { setPw(''); setPw2(''); setErr(null); setBusy(false); setShow(false); bump(n => n + 1) }; askListeners.add(f); return () => { askListeners.delete(f) } }, [])
  const a = asking
  // Esc zamyka okno. „Wstecz” też: okno dokłada własny wpis historii, więc cofnięcie zamyka je zamiast zmieniać zakładkę pod spodem
  // (po zmianie zakładki podgląd przywracania nie miałby gdzie się pojawić). Wpis powstaje przed pokazaniem okna (useLayoutEffect):
  // inaczej „Wstecz” tuż po jego pojawieniu się zmieniałoby zakładkę.
  useLayoutEffect(() => {
    if (!a) return
    let own = true
    history.pushState({ ...(history.state ?? {}), passwordDialog: true }, '')
    const pop = () => { own = false; a.done(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); a.done(null) } }
    window.addEventListener('popstate', pop); document.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('popstate', pop); document.removeEventListener('keydown', key)
      // okno zamknięte inaczej niż „Wstecz”: zdejmujemy własny wpis historii
      if (own && (history.state as { passwordDialog?: boolean } | null)?.passwordDialog) history.back()
    }
  }, [a])
  if (!a) return null
  const save = a.ask.kind === 'save'
  const submit = async () => {
    if (save) {
      if (pw.length < MIN_PASSWORD) return setErr(`Hasło musi mieć co najmniej ${MIN_PASSWORD} znaków.`)
      if (pw !== pw2) return setErr('Hasła nie są takie same.')
      return a.done(pw)
    }
    if (a.ask.kind !== 'open') return
    setBusy(true); setErr(null)
    try { const text = await decryptBackup(a.ask.file, pw); a.done(text) }
    catch (e: any) { setBusy(false); setErr(e instanceof BackupPasswordError ? 'Błędne hasło albo plik jest uszkodzony. Dane na urządzeniu bez zmian.' : String(e?.message ?? e)) }
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="haslo-kopii-tytul" id="haslo-kopii" style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <form className="card" style={{ maxWidth: 420, width: '100%', margin: 0, maxHeight: '100%', overflow: 'auto' }} onSubmit={e => { e.preventDefault(); submit() }}>
        <h3 id="haslo-kopii-tytul">{save ? 'Hasło do kopii zapasowej' : 'Kopia zaszyfrowana hasłem'}</h3>
        {a.ask.kind === 'open' && <p className="small">Plik {a.ask.name} jest zaszyfrowany. Podaj hasło ustawione przy jego zapisie.</p>}
        <label>Hasło<input type={show ? 'text' : 'password'} autoFocus autoComplete={save ? 'new-password' : 'current-password'} data-backup-password value={pw} onChange={e => setPw(e.target.value)} /></label>
        {save && <label>Powtórz hasło<input type={show ? 'text' : 'password'} autoComplete="new-password" data-backup-password2 value={pw2} onChange={e => setPw2(e.target.value)} /></label>}
        <label className="check small"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> pokaż hasło</label>
        {save && <p className="small warn" data-backup-password-warning style={{ padding: 8, borderRadius: 8 }}><b>Zapomnianego hasła nie da się odzyskać.</b> Aplikacja nigdzie go nie zapisuje. Bez hasła tego pliku nie odczyta nikt – ani Ty, ani autor aplikacji. Zapisz hasło w bezpiecznym miejscu, np. w menedżerze haseł.</p>}
        {err && <p className="small warn" role="alert" data-backup-password-error>{err}</p>}
        <div className="row" style={{ gap: 8, justifyContent: 'flex-start' }}>
          <button type="submit" className="primary" disabled={busy} data-backup-password-ok>{save ? 'Zaszyfruj i zapisz kopię' : busy ? 'Odszyfrowuję…' : 'Odszyfruj'}</button>
          <button type="button" disabled={busy} onClick={() => a.done(null)}>Anuluj</button></div>
      </form>
    </div>)
}

/** Wynik ostatniego eksportu i kopia czekająca na potwierdzenie – widoczne w każdej zakładce. Tu też pytanie o hasło kopii (A11). */
export function BackupOutcome() {
  return <><PasswordDialog /><EncryptOffer /><BackupOutcomeCard /></>
}
/**
 * Przełącznik szyfrowania jest ustawieniem urządzenia i nie przenosi się z kopią. Po przywróceniu zaszyfrowanej kopii na urządzeniu
 * bez szyfrowania kolejne kopie byłyby jawne bez ostrzeżenia – stąd propozycja włączenia jednym kliknięciem (zostaje do decyzji, także po przeładowaniu).
 */
export async function offerEncryption() { if (!(await getMeta('backupEncrypt', false))) await setMeta('backupEncryptOffer', true) }
function EncryptOffer() {
  const st = useLive(() => Promise.all([getMeta('backupEncryptOffer', false), getMeta('backupEncrypt', false)]).then(([offer, on]) => offer && !on))
  if (!st) return null
  return (
    <div className="card warn" id="propozycja-szyfrowania" role="status"><b>Przywrócona kopia była zaszyfrowana hasłem</b>
      <p className="small">Na tym urządzeniu szyfrowanie kopii jest wyłączone, więc kolejne kopie będą zapisywane bez hasła – jawnym tekstem. Ustawienie szyfrowania nie przenosi się z kopią.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
        <button className="primary" data-encrypt-on onClick={() => Promise.all([setMeta('backupEncrypt', true), setMeta('backupEncryptOffer', false)])}>Włącz szyfrowanie kopii</button>
        <button data-encrypt-skip onClick={() => setMeta('backupEncryptOffer', false)}>Zostaw bez szyfrowania</button></div>
    </div>)
}
function BackupOutcomeCard() {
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
