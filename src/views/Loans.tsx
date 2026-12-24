/** Majątek poza rachunkami – etap M2: zobowiązania (kredyty i pożyczki) z harmonogramem, nadpłatami i saldem z banku. */
import { useState } from 'react'
import { localDay } from '../core/day'
import { date, inCcy, n2, zl } from '../fmt'
import { INSTALLMENTS, LOAN_TYPES, loansSummary, type Loan, type LoanRow, type LoanType, afterTerm } from '../core/loans'
import type { WealthItem } from '../core/wealth'
import type { Property } from '../core/property'
import { addLoan, changeLoan, deleteWealth } from '../wealth'
import type { Rates } from '../ui/wealthRates'

const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']
const today = () => localDay()
const num = (v: string): number | undefined => { const t = v.trim().replace(/\s/g, '').replace(',', '.'); if (!t) return undefined; const n = Number(t); return Number.isFinite(n) ? n : NaN }
const money = (v: number, currency: string) => currency === 'PLN' ? zl(v) : inCcy(v, currency)
const pct = (v: number) => `${String(v).replace('.', ',')}%`

interface Fields { name: string; type: LoanType; currency: string; principal: string; start: string; months: string; rate: string; installments: Loan['installments']; collateral: string }

/** Nowe zobowiązanie albo zmiana opisu istniejącego. */
function LoanForm({ edit, properties, onDone }: { edit?: Loan; properties: Property[]; onDone: () => void }) {
  const [f, setF] = useState<Fields>(() => edit
    ? { name: edit.name, type: edit.type, currency: edit.currency, principal: String(edit.principal), start: edit.start, months: edit.months === undefined ? '' : String(edit.months), rate: '', installments: edit.installments, collateral: edit.collateral ?? '' }
    : { name: '', type: 'hipoteczny', currency: 'PLN', principal: '', start: '', months: '', rate: '', installments: 'równe', collateral: '' })
  const [err, setErr] = useState<string | null>(null)
  const set = (p: Partial<Fields>) => setF({ ...f, ...p })
  const save = async () => {
    try {
      const principal = num(f.principal), months = num(f.months), rate = num(f.rate)
      if (!f.name.trim()) throw new Error('Podaj nazwę.')
      if (principal === undefined || !(principal > 0)) throw new Error('Podaj kwotę większą od zera.')
      if (!f.start || f.start > today()) throw new Error('Podaj dzień uruchomienia (albo dzień salda), nie późniejszy niż dzisiaj.')
      if (months !== undefined && !(Number.isInteger(months) && months >= 1 && months <= 600)) throw new Error('Okres podaj w pełnych miesiącach, od 1 do 600.')
      const common = { name: f.name, type: f.type, principal, start: f.start, months, installments: f.installments, collateral: f.collateral || undefined }
      if (edit) await changeLoan(edit.id, l => ({ ...l, ...common }))
      else {
        if (months !== undefined && rate === undefined) throw new Error('Podaj oprocentowanie – bez niego nie da się policzyć harmonogramu.')
        if (rate !== undefined && !(rate >= 0 && rate <= 100)) throw new Error('Oprocentowanie podaj w procentach, od 0 do 100.')
        await addLoan({ ...common, currency: f.currency, rates: rate === undefined ? [] : [{ from: f.start, rate }] })
      }
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="form" data-loan-form>
      <div className="two">
        <label>Nazwa<input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="np. Kredyt na mieszkanie" /></label>
        <label>Rodzaj<select value={f.type} onChange={e => set({ type: e.target.value as LoanType })}>{LOAN_TYPES.map(t => <option key={t}>{t}</option>)}</select></label>
      </div>
      <div className="three">
        <label>Kwota kredytu albo obecne saldo<input inputMode="decimal" value={f.principal} onChange={e => set({ principal: e.target.value })} placeholder="0,00" /></label>
        <label>Dzień uruchomienia albo dzień salda<input type="date" max={today()} value={f.start} onChange={e => set({ start: e.target.value })} /></label>
        {!edit && <label>Waluta<select value={f.currency} onChange={e => set({ currency: e.target.value })}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>}
      </div>
      <div className="three">
        <label>Liczba rat od tego dnia<input inputMode="numeric" value={f.months} onChange={e => set({ months: e.target.value })} placeholder="np. 300" /></label>
        {!edit && <label>Oprocentowanie roczne, %<input inputMode="decimal" value={f.rate} onChange={e => set({ rate: e.target.value })} placeholder="np. 7,2" /></label>}
        <label>Raty<select value={f.installments} onChange={e => set({ installments: e.target.value as Loan['installments'] })}>{INSTALLMENTS.map(t => <option key={t}>{t}</option>)}</select></label>
        {properties.length > 0 && <label>Zabezpieczenie<select value={f.collateral} onChange={e => set({ collateral: e.target.value })}><option value="">brak</option>{properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      </div>
      <p className="small muted">Bez historii kredytu wpisz obecne saldo, dzień tego salda i liczbę pozostałych rat. Puste pole rat oznacza zobowiązanie bez harmonogramu (limit, karta) – saldo aktualizujesz wtedy ręcznie.</p>
      {err && <p className="small" role="alert">⚠ {err}</p>}
      <button className="primary" onClick={save}>{edit ? 'Zapisz zmiany' : 'Zapisz zobowiązanie'}</button>{' '}<button onClick={onDone}>Anuluj</button>
    </div>)
}

/** Jedna lista zdarzeń kredytu (stopy, nadpłaty albo salda z banku) z formularzem dopisania. */
export function Events<T extends { amount?: number; rate?: number }>({ title, rows, label, onAdd, onRemove, amountLabel, extra, hint, from, future, minRows = 0 }: {
  title: string; rows: (T & { day: string })[]; label: (r: T) => string; onAdd: (day: string, value: number, option: string) => Promise<void>; onRemove: (day: string) => Promise<void>
  amountLabel: string; /** Najwcześniejszy dozwolony dzień. */ from?: string; /** Czy wolno wpisać dzień przyszły (zapowiedziana zmiana stopy). */ future?: boolean; extra?: { label: string; options: [string, string][] }; hint?: string; minRows?: number
}) {
  const [day, setDay] = useState(today()), [value, setValue] = useState(''), [option, setOption] = useState(extra?.options[0][0] ?? ''), [err, setErr] = useState<string | null>(null)
  const add = async () => {
    try {
      const v = num(value)
      if (v === undefined || Number.isNaN(v)) throw new Error('Podaj liczbę.')
      if (!day) throw new Error('Podaj dzień.')
      if (!future && day > today()) throw new Error('Dzień nie może być późniejszy niż dzisiaj.')
      if (from && day < from) throw new Error(`Dzień nie może być wcześniejszy niż ${date(from)} (początek zobowiązania).`)
      await onAdd(day, v, option); setValue(''); setErr(null)
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <details data-events={title}><summary>{title} ({rows.length})</summary>
      {hint && <p className="muted">{hint}</p>}
      {rows.length > 0 && <table className="t small"><tbody>{rows.map(r => <tr key={r.day}><td className="l">{date(r.day)}</td><td className="r">{label(r)}</td>
        <td className="r">{rows.length > minRows && <button aria-label={`Usuń wpis z ${date(r.day)}`} onClick={() => onRemove(r.day).catch(e => setErr(e.message))}>Usuń</button>}</td></tr>)}</tbody></table>}
      <div className={extra ? 'three' : 'two'}>
        <label>Dzień<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        <label>{amountLabel}<input inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} /></label>
        {extra && <label>{extra.label}<select value={option} onChange={e => setOption(e.target.value)}>{extra.options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
      </div>
      {err && <p role="alert">⚠ {err}</p>}
      <button onClick={add}>Dodaj</button>
    </details>)
}

function LoanDetails({ r, day }: { r: LoanRow; day: string }) {
  const l = r.item, s = r.state
  const upcoming = s.rows.filter(x => x.date > day).slice(0, 12)
  const without = <T,>(xs: T[], key: keyof T, v: string) => xs.filter(x => x[key] !== v)
  return (
    <div className="held small" data-loan-details>
      <p>Odsetki zapłacone w {day.slice(0, 4)} r.: <b className="num">{money(s.interestYear, l.currency)}</b> · od początku: <b className="num">{money(s.interestPaid, l.currency)}</b>
        {s.end && <> · koniec spłaty: <b>{date(s.end)}</b></>}</p>
      {l.months !== undefined && <Events title="Oprocentowanie" amountLabel="Stopa roczna, %" minRows={1} from={l.start} future hint="Przy zmiennym oprocentowaniu wpisz nową stopę z dniem, od którego obowiązuje. Rata liczy się od nowa od następnego okresu."
        rows={[...l.rates].sort((a, b) => b.from.localeCompare(a.from)).map(x => ({ ...x, day: x.from }))} label={x => pct(x.rate!)}
        onAdd={(d, v) => changeLoan(l.id, c => ({ ...c, rates: [...without(c.rates, 'from', d), { from: d, rate: v }] }))}
        onRemove={d => changeLoan(l.id, c => ({ ...c, rates: without(c.rates, 'from', d) }))} />}
      {l.months !== undefined && <Events title="Nadpłaty" amountLabel={`Kwota, ${l.currency}`} from={l.start} extra={{ label: 'Skutek', options: [['okres', 'krótszy okres'], ['rata', 'niższa rata']] }}
        rows={[...l.overpayments].sort((a, b) => b.date.localeCompare(a.date)).map(x => ({ ...x, day: x.date }))} label={x => `${money(x.amount!, l.currency)} · ${(x as any).effect === 'okres' ? 'krótszy okres' : 'niższa rata'}`}
        onAdd={(d, v, o) => changeLoan(l.id, c => ({ ...c, overpayments: [...without(c.overpayments, 'date', d), { date: d, amount: v, effect: o as 'okres' | 'rata' }] }))}
        onRemove={d => changeLoan(l.id, c => ({ ...c, overpayments: without(c.overpayments, 'date', d) }))} />}
      <Events title="Saldo z banku" amountLabel={`Saldo, ${l.currency}`} from={l.start} hint="Saldo z wyciągu albo aplikacji banku wygrywa z wyliczeniem: od tego dnia harmonogram liczy się dalej od wpisanej kwoty. Gdy w tym dniu przypada rata, wpisz saldo już po jej pobraniu."
        rows={[...l.balances].sort((a, b) => b.date.localeCompare(a.date)).map(x => ({ ...x, day: x.date }))} label={x => money(x.amount!, l.currency)}
        onAdd={(d, v) => changeLoan(l.id, c => ({ ...c, balances: [...without(c.balances, 'date', d), { date: d, amount: v }] }))}
        onRemove={d => changeLoan(l.id, c => ({ ...c, balances: without(c.balances, 'date', d) }))} />
      {upcoming.length > 0 && <details data-schedule><summary>Harmonogram: najbliższe raty ({upcoming.length} z {s.rows.filter(x => x.date > day).length})</summary>
        <div className="scroll"><table className="t small"><thead><tr><th className="l">Termin</th><th>Rata</th><th>Kapitał</th><th>Odsetki</th><th>Saldo po racie</th></tr></thead>
          <tbody>{upcoming.map(x => <tr key={x.n}><td className="l">{date(x.date)}</td><td className="r num">{n2(x.payment)}</td><td className="r num">{n2(x.capital)}</td>
            <td className="r num">{n2(x.interest)}</td><td className="r num">{n2(x.balance)}</td></tr>)}</tbody></table></div>
        <p className="muted">Kwoty w {l.currency}.</p>
        <p className="muted">Wyliczenie przybliżone: odsetki miesięczne od salda, bez prowizji i ubezpieczeń. Bank może liczyć inaczej – wpisz saldo z banku, żeby je wyrównać.</p>
      </details>}
    </div>)
}

function LoanLine({ r, day, properties }: { r: LoanRow; day: string; properties: Property[] }) {
  const l = r.item, s = r.state
  const [open, setOpen] = useState<'details' | 'edit' | null>(null)
  const rest = afterTerm(l)
  const rate = [...l.rates].sort((a, b) => a.from.localeCompare(b.from)).filter(x => x.from <= day).pop() ?? l.rates[0]
  return (
    <div className="row" data-loan={l.name}>
      <div className="grow">
        <b>{l.name}</b> <span className="small muted">{[l.type, rate ? pct(rate.rate) : null, l.months !== undefined ? `raty ${l.installments}` : 'bez harmonogramu'].filter(Boolean).join(' · ')}</span>
        {rest && <div className="small warn" data-loan-after-term>Do sprawdzenia z bankiem: po planowanej ostatniej racie ({date(rest.planned)}) zostaje {money(rest.amount, l.currency)}. Liczę tę kwotę w racie {date(rest.date)}.</div>}
        <div className="small muted">
          {s.next ? <>najbliższa rata {date(s.next.date)}: <span className="num">{money(s.next.payment, l.currency)}</span></> : l.months !== undefined ? 'spłacony' : 'saldo z wpisów ręcznych'}
          {s.manual && <> · saldo liczone od wpisu z banku z {date(s.manual.date)}</>}
          {l.collateral && properties.some(p => p.id === l.collateral) && <> · zabezpieczenie: {properties.find(p => p.id === l.collateral)!.name}</>}
        </div>
      </div>
      <div className="right">
        <b className="num">{money(s.balance, l.currency)}</b>
        {l.currency !== 'PLN' && <div className="small muted num">{r.pln === null ? 'brak kursu' : `= ${zl(r.pln)}`}</div>}
      </div>
      <div>
        <button onClick={() => setOpen(open === 'details' ? null : 'details')}>Szczegóły i zmiany</button>{' '}
        <button onClick={() => setOpen(open === 'edit' ? null : 'edit')}>Edytuj</button>{' '}
        <button className="danger" onClick={() => confirm(`Usunąć zobowiązanie „${l.name}” razem z historią?`) && deleteWealth(l.id)}>Usuń</button>
      </div>
      {open === 'details' && <div style={{ flexBasis: '100%' }}><LoanDetails r={r} day={day} /></div>}
      {open === 'edit' && <div style={{ flexBasis: '100%' }}><LoanForm edit={l} properties={properties} onDone={() => setOpen(null)} /></div>}
    </div>)
}

export function LoansCard({ items, rates }: { items: WealthItem[]; rates: Rates | undefined }) {
  const [adding, setAdding] = useState(false)
  const day = today()
  const sum = loansSummary(items, day, c => rates?.[c] ?? null)
  const properties = items.filter((w): w is Property => w.kind === 'property')
  return (
    <div className="card" id="zobowiazania"><h3>Zobowiązania</h3>
      <p className="small muted">Kredyty i pożyczki. Aplikacja liczy saldo, ratę i odsetki z harmonogramu; saldo wpisane z banku zawsze wygrywa. Zobowiązania nie wpływają na wynik inwestycji ani podatek.</p>
      {sum.rows.length > 0 && <div className="kpis">
        <div className="kpi" data-kpi="dlug"><span>Do spłaty</span><b className="num">{zl(sum.total)}</b></div>
        {sum.monthly > 0 && <div className="kpi" data-kpi="raty"><span>Najbliższe raty, razem</span><b className="num">{zl(sum.monthly)}</b></div>}
        {sum.interestYear > 0 && <div className="kpi" data-kpi="odsetki-kredytu"><span>Odsetki zapłacone w {day.slice(0, 4)} r.</span><b className="num">{zl(sum.interestYear)}</b></div>}
      </div>}
      {rates && sum.unconverted.length > 0 && <p className="small warn">Bez kursu waluty, poza sumami w złotych: {sum.unconverted.map(r => `${r.item.name} (${inCcy(r.state.balance, r.item.currency)})`).join(', ')}.</p>}
      <div className="list">{sum.rows.map(r => <LoanLine key={r.item.id} r={r} day={day} properties={properties} />)}</div>
      {!sum.rows.length && !adding && <p className="small muted">Brak wpisów.</p>}
      {adding ? <LoanForm properties={properties} onDone={() => setAdding(false)} /> : <button onClick={() => setAdding(true)}>+ Dodaj zobowiązanie</button>}
    </div>)
}
