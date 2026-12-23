/** #03: start bez pliku – ręczny stan w dwóch krokach, import plików albo przywrócenie kopii. */
import { useState } from 'react'
import { db } from '../db'
import { useLive } from '../model'
import { WRAPPERS, type Account } from '../core/types'
import { BackupPicker, ManualReportForm, RestorePreview, type Restore } from './More'
import { ImportBox } from './Start'
import { addManualAccount } from './shared'

const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']

/** Zawsze zamontowany na zakładce Portfel: karty wyboru tylko bez danych, rozpoczęty kreator i podgląd kopii zostają. */
export function Begin({ empty }: { empty: boolean }) {
  const [step, setStep] = useState<null | 'account' | { key: string }>(null)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [restored, setRestored] = useState<string[] | null>(null)
  const [f, setF] = useState({ label: '', currency: 'PLN', wrapper: 'Zwykły' as Account['wrapper'] })
  const [err, setErr] = useState<string | null>(null)
  const account = useLive(async () => typeof step === 'object' && step ? (await db.accounts.get(step.key)) ?? null : null, [step])
  const next = async () => {
    if (!f.label.trim()) { setErr('Podaj nazwę rachunku.'); return }
    try { setStep({ key: await addManualAccount({ ...f, broker: f.label, number: '' }) }); setErr(null) } catch (e: any) { setErr(e.message) }
  }
  return (
    <>
      {empty && !step && <>
        <p>Zacznij od jednej z trzech dróg.</p>
        <div className="card" id="start-recznie"><h3>Wpisz stan ręcznie</h3>
          <p className="small">Gotówka, lokaty i papiery na wybrany dzień, bez wpisywania historii operacji.</p>
          <button className="primary" onClick={() => setStep('account')}>Wpisz stan ręcznie</button></div>
      </>}
      {step === 'account' && <div className="card form" id="kreator-rachunek"><h3>Krok 1 z 2: rachunek</h3>
        <label>Nazwa rachunku<input value={f.label} onChange={e => setF({ ...f, label: e.target.value })} placeholder="np. Konto w banku" /></label>
        <div className="two">
          <label>Typ rachunku<select value={f.wrapper} onChange={e => setF({ ...f, wrapper: e.target.value as Account['wrapper'] })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select></label>
          <label>Waluta<select value={f.currency} onChange={e => setF({ ...f, currency: e.target.value })}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>
        </div>
        {err && <p className="small">⚠ {err}</p>}
        <button className="primary" onClick={next}>Dalej</button>{' '}<button onClick={() => { setStep(null); setErr(null) }}>Anuluj</button>
      </div>}
      {account && <div className="card" id="kreator-stan"><h3>Krok 2 z 2: stan rachunku</h3>
        <p className="small muted">Stan na dzień pokazuje, co masz teraz. Historię operacji (potrzebną do wyniku i podatku) dopiszesz albo zaimportujesz później.</p>
        <ManualReportForm a={account} onDone={() => setStep(null)} />
      </div>}
      {empty && !step && <>
        <ImportBox />
        <div className="card" id="start-kopia"><h3>Przywróć kopię</h3>
          <p className="small">Masz plik kopii z tego albo innego urządzenia.</p>
          <BackupPicker label="Wybierz plik kopii" onPick={setRestore} /></div>
      </>}
      {restore && <RestorePreview r={restore} onClose={notes => { setRestore(null); setRestored(notes ?? null) }} />}
      {restored && <div className="card" role="status"><b>Kopia przywrócona.</b>{restored.length > 0 && <ul className="small">{restored.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        <button className="small" onClick={() => setRestored(null)}>Zamknij</button></div>}
    </>
  )
}

/** Są rachunki, ale nic na nich nie ma – zamiast pustych wykresów. */
export function NoOperations({ onAdd, onState }: { onAdd: () => void; onState: () => void }) {
  return (
    <div className="card" id="pierwsza-operacja"><h3>Dodaj pierwszą operację</h3>
      <p className="small">Masz rachunek, ale nie ma na nim jeszcze operacji ani stanu.</p>
      <button className="primary" onClick={onAdd}>Dodaj operację</button>{' '}<button onClick={onState}>Wpisz stan rachunku</button></div>
  )
}
