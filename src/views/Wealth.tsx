/** Majątek poza rachunkami inwestycyjnymi – etap M1: konta oszczędnościowe, lokaty, konta osobiste i gotówka. */
import { useState } from 'react'
import { localDay } from '../core/day'
import { db } from '../db'
import { useLive } from '../model'
import { date, inCcy, zl } from '../fmt'
import { SAVING_TYPES, daysSinceUpdate, history, savingsSummary, yearlyInterest, type Saving, type SavingRow, type SavingType } from '../core/wealth'
import { addSaving, deleteWealth, removeBalance, setBalance, updateSaving } from '../wealth'
import { useRates } from '../ui/wealthRates'
import { LoansCard } from './Loans'
import { PropertiesCard } from './Properties'

const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']
const today = () => localDay()
/** Pole liczbowe: puste = brak wartości; przecinek dziesiętny przyjmowany jak kropka. */
const num = (v: string): number | undefined => { const t = v.trim().replace(/\s/g, '').replace(',', '.'); if (!t) return undefined; const n = Number(t); return Number.isFinite(n) ? n : NaN }

const money = (v: number, currency: string) => currency === 'PLN' ? zl(v) : inCcy(v, currency)

interface Fields { name: string; bank: string; type: SavingType; currency: string; amount: string; asOf: string; rate: string; until: string }
const EMPTY: Fields = { name: '', bank: '', type: 'konto oszczędnościowe', currency: 'PLN', amount: '', asOf: '', rate: '', until: '' }

/** Formularz nowego wpisu albo zmiany opisu istniejącego (saldo i waluta istniejącego wpisu zmienia się osobno). */
function SavingForm({ edit, onDone }: { edit?: Saving; onDone: () => void }) {
  const [f, setF] = useState<Fields>(() => edit ? { ...EMPTY, name: edit.name, bank: edit.bank ?? '', type: edit.type, currency: edit.currency, rate: edit.rate === undefined ? '' : String(edit.rate), until: edit.until ?? '' } : { ...EMPTY, asOf: today() })
  const [err, setErr] = useState<string | null>(null)
  const set = (p: Partial<Fields>) => setF({ ...f, ...p })
  const save = async () => {
    try {
      const rate = num(f.rate), amount = num(f.amount)
      if (!f.name.trim()) throw new Error('Podaj nazwę.')
      if (rate !== undefined && !(rate >= 0 && rate <= 100)) throw new Error('Oprocentowanie podaj w procentach, od 0 do 100.')
      const common = { name: f.name, bank: f.bank, type: f.type, rate, until: f.type === 'lokata' && f.until ? f.until : undefined }
      if (edit) await updateSaving(edit.id, common)
      else {
        if (amount === undefined || !(amount >= 0)) throw new Error('Podaj saldo (liczba nie mniejsza od zera).')
        if (!f.asOf || f.asOf > today()) throw new Error('Podaj dzień salda, nie późniejszy niż dzisiaj.')
        await addSaving({ ...common, currency: f.currency, balance: { date: f.asOf, amount } })
      }
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="form" data-saving-form>
      <div className="two">
        <label>Nazwa<input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="np. Konto oszczędnościowe" /></label>
        <label>Bank (opcjonalnie)<input value={f.bank} onChange={e => set({ bank: e.target.value })} /></label>
      </div>
      <div className="three">
        <label>Rodzaj<select value={f.type} onChange={e => set({ type: e.target.value as SavingType })}>{SAVING_TYPES.map(t => <option key={t}>{t}</option>)}</select></label>
        {!edit && <label>Waluta<select value={f.currency} onChange={e => set({ currency: e.target.value })}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>}
        <label>Oprocentowanie roczne, % (opcjonalnie)<input inputMode="decimal" value={f.rate} onChange={e => set({ rate: e.target.value })} placeholder="np. 5" /></label>
        {f.type === 'lokata' && <label>Koniec lokaty<input type="date" value={f.until} onChange={e => set({ until: e.target.value })} /></label>}
      </div>
      {!edit && <div className="two">
        <label>Saldo<input inputMode="decimal" value={f.amount} onChange={e => set({ amount: e.target.value })} placeholder="0,00" /></label>
        <label>Stan na dzień<input type="date" max={today()} value={f.asOf} onChange={e => set({ asOf: e.target.value })} /></label>
      </div>}
      {err && <p className="small" role="alert">⚠ {err}</p>}
      <button className="primary" onClick={save}>{edit ? 'Zapisz zmiany' : 'Zapisz wpis'}</button>{' '}<button onClick={onDone}>Anuluj</button>
    </div>)
}

/** Nowe saldo z datą i historia wcześniejszych wpisów. */
function BalanceForm({ s, onDone }: { s: Saving; onDone: () => void }) {
  const [amount, setAmount] = useState(''), [asOf, setAsOf] = useState(today()), [err, setErr] = useState<string | null>(null)
  const rows = history(s).reverse()
  const save = async () => {
    try {
      const a = num(amount)
      if (a === undefined || !(a >= 0)) throw new Error('Podaj saldo (liczba nie mniejsza od zera).')
      if (!asOf || asOf > today()) throw new Error('Podaj dzień salda, nie późniejszy niż dzisiaj.')
      // #202: inna kwota dla dnia, który ma już saldo, zastępuje je bez śladu – najpierw pytamy
      const old = s.balances.find(b => b.date === asOf)
      if (old && old.amount !== a && !confirm(`Saldo z ${date(asOf)} już jest: ${inCcy(old.amount, s.currency)}. Zastąpić je kwotą ${inCcy(a, s.currency)}?`)) return
      await setBalance(s.id, { date: asOf, amount: a })
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="held small" data-balance-form>
      <div className="two">
        <label>Nowe saldo, {s.currency}<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0,00" /></label>
        <label>Stan na dzień<input type="date" max={today()} value={asOf} onChange={e => setAsOf(e.target.value)} /></label>
      </div>
      {err && <p role="alert">⚠ {err}</p>}
      <button className="primary" onClick={save}>Zapisz saldo</button>{' '}<button onClick={onDone}>Zamknij</button>
      <details><summary>Historia sald ({rows.length})</summary>
        <table className="t small"><tbody>{rows.map(b => <tr key={b.date}><td className="l">{date(b.date)}</td><td className="r num">{inCcy(b.amount, s.currency)}</td>
          <td className="r">{rows.length > 1 && <button aria-label={`Usuń saldo z ${date(b.date)}`} onClick={() => removeBalance(s.id, b.date).catch(e => setErr(e.message))}>Usuń</button>}</td></tr>)}</tbody></table>
      </details>
    </div>)
}

function SavingLine({ r, day }: { r: SavingRow; day: string }) {
  const s = r.item
  const [open, setOpen] = useState<'balance' | 'edit' | null>(null)
  const interest = yearlyInterest(s), age = daysSinceUpdate(s, day)
  return (
    <div className="row" data-saving={s.name}>
      <div className="grow">
        <b>{s.name}</b> <span className="small muted">{[s.bank, s.type, s.rate !== undefined ? `${String(s.rate).replace('.', ',')}%` : null].filter(Boolean).join(' · ')}</span>
        <div className="small muted">
          stan na {date(r.asOf)}
          {r.locked && <> · {s.until ? `zablokowane do ${date(s.until)}` : 'lokata bez podanego terminu'}</>}
          {interest && interest.net > 0 && <> · szacunek odsetek po podatku: {money(interest.net, s.currency)} rocznie</>}
        </div>
        {r.matured && <div className="small warn">Termin lokaty minął {date(s.until)} – saldo liczy się jako dostępne. Zaktualizuj wpis.</div>}
        {r.stale && <div className="small warn" data-stale>Saldo sprzed {age} dni – zaktualizuj je, żeby sumy były aktualne.</div>}
      </div>
      <div className="right">
        <b className="num">{money(r.amount, s.currency)}</b>
        {s.currency !== 'PLN' && <div className="small muted num">{r.pln === null ? 'brak kursu' : `= ${zl(r.pln)}`}</div>}
      </div>
      <div>
        <button onClick={() => setOpen(open === 'balance' ? null : 'balance')}>Aktualizuj saldo</button>{' '}
        <button onClick={() => setOpen(open === 'edit' ? null : 'edit')}>Edytuj</button>{' '}
        <button className="danger" onClick={() => confirm(`Usunąć wpis „${s.name}” razem z historią sald?`) && deleteWealth(s.id)}>Usuń</button>
      </div>
      {open === 'balance' && <div style={{ flexBasis: '100%' }}><BalanceForm s={s} onDone={() => setOpen(null)} /></div>}
      {open === 'edit' && <div style={{ flexBasis: '100%' }}><SavingForm edit={s} onDone={() => setOpen(null)} /></div>}
    </div>)
}

export function WealthSection() {
  const items = useLive(() => db.wealth.toArray())
  const [adding, setAdding] = useState(false)
  const rates = useRates((items ?? []).flatMap(w => 'currency' in w ? [w.currency] : []))
  if (!items) return null
  const day = today()
  const sum = savingsSummary(items, day, c => rates?.[c] ?? null)
  const waiting = !rates && items.some(w => 'currency' in w && w.currency !== 'PLN')
  return (<>
    <div className="card" id="oszczednosci"><h3>Oszczędności</h3>
      <p className="small muted">Konta oszczędnościowe, lokaty, konta osobiste i gotówka. Saldo wpisujesz samodzielnie. Te kwoty nie wchodzą do wyniku inwestycji, stóp zwrotu ani do PIT-38 – odsetki rozlicza bank.</p>
      {sum.rows.length > 0 && <div className="kpis">
        <div className="kpi" data-kpi="dostepne"><span>Dostępne od ręki</span><b className="num">{zl(sum.available)}</b></div>
        {sum.locked > 0 && <div className="kpi" data-kpi="lokaty"><span>Na lokatach przed terminem</span><b className="num">{zl(sum.locked)}</b></div>}
        {sum.interestNet > 0 && <div className="kpi" data-kpi="odsetki"><span>Szacunek odsetek po podatku, rocznie</span><b className="num">{zl(sum.interestNet)}</b></div>}
      </div>}
      {waiting && <p className="small muted">Pobieram kursy walut…</p>}
      {!waiting && sum.unconverted.length > 0 && <p className="small warn" data-unconverted>Bez kursu waluty, poza sumami w złotych: {sum.unconverted.map(r => `${r.item.name} (${inCcy(r.amount, r.item.currency)})`).join(', ')}. Kwoty przeliczą się, gdy kurs NBP będzie dostępny albo ustawisz kurs zapasowy poniżej.</p>}
      <div className="list">{sum.rows.map(r => <SavingLine key={r.item.id} r={r} day={day} />)}</div>
      {!sum.rows.length && !adding && <p className="small muted">Brak wpisów.</p>}
      {adding ? <SavingForm onDone={() => setAdding(false)} /> : <button onClick={() => setAdding(true)}>+ Dodaj oszczędności</button>}
    </div>
    <PropertiesCard items={items} rates={rates} />
    <LoansCard items={items} rates={rates} />
  </>)
}
