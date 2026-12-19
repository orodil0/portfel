import { isAssetId, symLabel } from '../core/assetId'
import { useEffect, useRef, useState } from 'react'
import { newAccountKey } from '../core/accounts'
import { accountState, type AccountState } from '../core/accountState'
import { buildManualReport, foreignPrevious, rowsFrom, snapshotPrices, type ManualRow } from '../core/manualReport'
import { db, localCounts, wipe, getMeta, setMeta } from '../db'
import { restoreBackup } from '../restore'
import { useSort } from '../ui/sort'
import { BackupInfo } from '../ui/Backup'
import { checkBackup, SETTING_LABEL, SETTINGS_KEYS, type BackupCheck, type TableName } from '../core/backup'
import { useLive, type Model } from '../model'
import { WRAPPERS, type Account } from '../core/types'
import { zl, date } from '../fmt'
import { VersionCard } from '../ui/Update'
import { AmbiguousPrices, MissingCosts, MissingPrices, PriceList, SuspectPrices } from '../ui/Prices'
import { reportState } from '../core/reports'
import { CLS_VERIFIED, classify, type Cls } from '../core/classify'
import type { Performance } from '../core/performance'
import { YEAR, accountFormRequest, downloadBackup } from './shared'
import { ImportBox } from './Start'
import { deleteLoss } from './Transactions'

/* ------------------------------------------------------------------ więcej */
function FxCard() {
  const fb = useLive(() => getMeta<Record<string, number>>('fxFallback', {})) ?? {}
  return (
    <div className="card"><h3>Kursy walut</h3>
      <p className="small muted">Kursy średnie NBP pobierane są automatycznie (api.nbp.pl). Kursy zapasowe są używane tylko wtedy, gdy NBP jest niedostępny – wynik będzie wtedy przybliżony.</p>
      <div className="three">{['EUR', 'USD', 'GBP'].map(c => (
        <label key={c}>{c}/PLN<input type="number" inputMode="decimal" value={fb[c] ?? ''} placeholder="brak"
          onChange={e => setMeta('fxFallback', { ...fb, [c]: e.target.value === '' ? undefined : +e.target.value })} /></label>))}</div>
    </div>
  )
}

/** Ręczna klasyfikacja walorów: rynek/indeks, branża, klasa, region i waluta ekspozycji. */
function ClassCard({ m }: { m: Model }) {
  const ov = useLive(() => getMeta<Record<string, Partial<Cls>>>('classOverrides', {})) ?? {}
  const syms = [...new Map(m.holdings.map(h => [h.symbol, h])).values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
  const opts = (k: keyof Cls) => [...new Set(m.holdings.map(h => h[k]).filter(Boolean) as string[])].sort()
  const set = (symbol: string, k: keyof Cls, v: string) => {
    const cur = { ...ov[symbol] }
    if (v.trim()) cur[k] = v.trim(); else delete cur[k]
    setMeta('classOverrides', { ...ov, [symbol]: cur })
  }
  const fields: [keyof Cls, string][] = [['market', 'Rynek / indeks'], ['sector', 'Branża'], ['assetClass', 'Klasa'], ['exposure', 'Waluta ekspozycji']]
  return (
    <div className="card"><details><summary><b>Klasyfikacja walorów</b> <span className="small muted">rynek, branża, klasa, waluta – do ekspozycji na pulpicie</span></summary>
      {fields.map(([k]) => <datalist key={k} id={'dl-' + k}>{opts(k).map(o => <option key={o} value={o} />)}</datalist>)}
      <div className="scroll"><table className="t small"><thead><tr><th>Walor</th>{fields.map(([k, l]) => <th key={k} className="l">{l}</th>)}<th></th></tr></thead>
        <tbody>{syms.map(h => { const auto = classify(h.symbol, h.broker, h.priceCurrency ?? 'PLN'); return (
          <tr key={h.symbol}><td><b>{symLabel(h.symbol)}</b></td>
            {fields.map(([k]) => <td key={k} className="l"><input list={'dl-' + k} defaultValue={ov[h.symbol]?.[k] ?? ''} placeholder={auto[k] ?? ''}
              onBlur={e => set(h.symbol, k, e.target.value)} /></td>)}
            <td>{ov[h.symbol] && Object.keys(ov[h.symbol]).length > 0 && <button onClick={() => { const { [h.symbol]: _, ...rest } = ov; setMeta('classOverrides', rest) }}>Przywróć</button>}</td></tr>) })}</tbody></table></div>
      <p className="small muted">Szare podpowiedzi to klasyfikacja automatyczna (skład WIG20 i branże z wbudowanej listy, stan {CLS_VERIFIED}). Wpisz własną wartość, aby ją zastąpić; puste pole przywraca automat.</p>
    </details></div>)
}

export function More({ m, newVersion }: { m: Model | null; newVersion: string | null }) {
  const accounts = useLive(() => db.accounts.toArray()) ?? []
  const losses = useLive(() => db.losses.toArray()) ?? []
  const prices = useLive(() => db.prices.toArray()) ?? []
  const [ly, setLy] = useState(YEAR - 1), [la, setLa] = useState(0), [lu, setLu] = useState(0)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [restored, setRestored] = useState<string[] | null>(null)
  return (
    <>
      <VersionCard next={newVersion} />
      <ImportBox />
      <AccountsCard accounts={accounts} m={m} />
      <div className="card"><h3>Straty z lat ubiegłych</h3>
        {losses.map(l => <div key={l.year} className="row"><span>{l.year}: {zl(l.amount)} (odliczono {zl(l.usedBefore)})</span><button onClick={() => deleteLoss(l.year)}>Usuń</button></div>)}
        <div className="three"><label>Rok<input type="number" value={ly} onChange={e => setLy(+e.target.value)} /></label>
          <label>Strata<input type="number" value={la} onChange={e => setLa(+e.target.value)} /></label>
          <label>Już odliczone<input type="number" value={lu} onChange={e => setLu(+e.target.value)} /></label></div>
        <button onClick={() => db.losses.put({ year: ly, amount: la, usedBefore: lu })}>Zapisz stratę</button>
        <p className="small muted">Stratę odliczasz przez 5 kolejnych lat, maks. 50% w jednym roku (albo jednorazowo do 5 mln zł – wpisz wtedy, ile już odliczono).</p>
      </div>
      <div className="card"><h3>Ceny</h3>
        <p className="small muted">Ceny pochodzą z pliku notowań i ostatnich raportów brokerów. Możesz je nadpisać; nowsze notowanie zastępuje starszą cenę.</p>
        {m && <MissingPrices holdings={m.holdings} title="Do uzupełnienia" />}
        {m && <AmbiguousPrices holdings={m.holdings} conflicts={m.conflicts} pinned={m.accountPrices} />}
        {m && <SuspectPrices rows={m.suspectPrices} label={a => m.engine.label(a)} />}
        {m && <MissingCosts holdings={m.holdings} />}
        <PriceList prices={prices} />
      </div>
      <FxCard />
      {m && <ClassCard m={m} />}
      {restore && <RestorePreview r={restore} onClose={notes => { setRestore(null); setRestored(notes ?? null) }} />}
      {restored && <div className="card" id="kopia-przywrocona" role="status"><b>Kopia przywrócona.</b> Przed zapisem została odtworzona i przeliczona na osobnych danych.
        {restored.length > 0 && <><p className="small">Uwagi, które nie są wadą pliku:</p><ul className="small">{restored.map((n, i) => <li key={i}>{n}</li>)}</ul></>}
        <button className="small" onClick={() => setRestored(null)}>Zamknij</button></div>}
      <div className="card"><h3>Kopia zapasowa i inne urządzenia</h3>
        <p className="small muted">Dane są tylko na tym urządzeniu. Aby przenieść je na telefon, wyeksportuj plik i zaimportuj go tam.</p>
        <BackupInfo dep={m} hasData={!!m && (m.tx.length > 0 || m.snapshots.length > 0)} />
        <button onClick={async () => downloadBackup('portfel')}>Eksportuj dane</button>{' '}
        <label className="btn">Importuj kopię<input type="file" accept=".json" hidden onChange={async e => {
          const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
          let d: unknown
          try { d = JSON.parse(await f.text()) } catch { alert('Plik nie jest poprawną kopią (uszkodzony JSON). Dane na urządzeniu bez zmian.'); return }
          try { setRestore({ name: f.name, data: d, check: checkBackup(d), local: await localCounts() }) } catch (x: any) { alert(x.message + ' Dane na urządzeniu bez zmian.') }
        }} /></label>{' '}
        <button className="danger" onClick={() => confirm('Usunąć wszystkie dane z tego urządzenia? Tej operacji nie da się cofnąć.') && wipe()}>Usuń wszystkie dane</button>
      </div>
      {m && m.engine.warnings.length > 0 && <div className="card small">{[...new Set(m.engine.warnings)].slice(0, 15).map((w, i) => <div key={i}>⚠ {w}</div>)}</div>}
      <div className="card small muted"><p>Portfel – wersja 0.1. Szacunki podatkowe według stanu prawnego na 2026 r.: FIFO, kursy NBP D-1, 19%.
        Aplikacja nie jest doradztwem podatkowym ani inwestycyjnym. Dane nie opuszczają urządzenia.</p></div>
    </>
  )
}

const TABLE_LABEL: Record<TableName, string> = {
  tx: 'transakcje', accounts: 'rachunki', raw: 'dane źródłowe XTB', snapshots: 'raporty stanu', prices: 'ceny',
  losses: 'straty z lat ubiegłych', issues: 'rejestr problemów importu', valuations: 'dzienne wyceny',
}
interface Restore { name: string; data: unknown; check: BackupCheck; local: Record<TableName, number> }

/** Podgląd przed przywróceniem kopii (audyt #20 A): co się zmieni, wybór przy brakach starszej kopii. */
function RestorePreview({ r, onClose }: { r: Restore; onClose: (notes?: string[]) => void }) {
  const { check: c, local } = r
  const current = useLive(async () => Object.fromEntries((await db.meta.bulkGet(SETTINGS_KEYS)).filter(Boolean).map(m => [m!.key, m!.value])))
  const [v1, setV1] = useState<'keep' | 'defaults'>('keep')
  const [miss, setMiss] = useState<'clear' | 'keep'>('clear')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lostMissing = c.missing.filter(t => local[t] > 0)
  const show = (v: unknown) => v === undefined ? 'domyślne' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'tak' : 'nie') : `${Object.keys(v as object).length} poz.`
  return (
    <div className="card warn"><h3>Przywrócić kopię?</h3>
      <p className="small">Plik {r.name}{c.exportedAt && <>, z dnia {date(c.exportedAt)}</>} (wersja {c.version}). Zastąpi dane na tym urządzeniu:</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Dane</th><th>Na urządzeniu</th><th>W kopii</th></tr></thead><tbody>
        {(Object.keys(TABLE_LABEL) as TableName[]).map(t => <tr key={t}><td className="l">{TABLE_LABEL[t]}</td><td className="r">{local[t]}</td><td className="r">{c.missing.includes(t) ? 'brak sekcji' : c.counts[t]}</td></tr>)}
      </tbody></table></div>
      {c.settings ? <>
        <p className="small">Ustawienia wpływające na wyniki zostaną wzięte z kopii (brak w kopii = wartość domyślna):</p>
        <div className="scroll"><table className="t small"><tbody>{SETTINGS_KEYS.filter(k => k !== 'settingsUnconfirmed').map(k => <tr key={k}><td className="l">{SETTING_LABEL[k]}</td><td>{show(current?.[k])} → {show(c.settings![k])}</td></tr>)}</tbody></table></div>
      </> : <>
        <p className="small"><b>Starsza kopia bez ustawień</b> (stawka podatku, JDG, OKI, ręczne klasyfikacje, kursy zapasowe). Nie da się ich odczytać z pliku. Wyniki zostaną oznaczone do sprawdzenia, dopóki nie potwierdzisz ustawień.</p>
        <label className="check small"><input type="radio" checked={v1 === 'keep'} onChange={() => setV1('keep')} /> zostaw ustawienia z tego urządzenia</label>
        <label className="check small"><input type="radio" checked={v1 === 'defaults'} onChange={() => setV1('defaults')} /> przywróć wartości domyślne</label>
      </>}
      {lostMissing.length > 0 && <>
        <p className="small">Kopia nie zawiera sekcji: {lostMissing.map(t => `${TABLE_LABEL[t]} (${local[t]} na urządzeniu)`).join(', ')}. Brak sekcji to nie to samo co pusta lista.</p>
        <label className="check small"><input type="radio" checked={miss === 'clear'} onChange={() => setMiss('clear')} /> usuń je (urządzenie = dokładnie kopia)</label>
        <label className="check small"><input type="radio" checked={miss === 'keep'} onChange={() => setMiss('keep')} /> zostaw lokalne (uwaga: mogą dotyczyć innych transakcji)</label>
      </>}
      {c.orphanEdits.length > 0 && <div className="small" id="osierocone-korekty">
        <p className="small">⚠ <b>Korekty bez wpisu w kopii: {c.orphanEdits.length}.</b> Kopia zawiera poprawki wpisów z importu, ale nie zawiera samych wpisów, których dotyczą. Korekty zostaną zachowane i nic nie zmienią, dopóki nie zaimportujesz ponownie pliku źródłowego z tymi wpisami.</p>
        <details><summary>Identyfikatory wpisów</summary>{c.orphanEdits.slice(0, 50).map(id => <div key={id}>{id}</div>)}{c.orphanEdits.length > 50 && <div>… i {c.orphanEdits.length - 50} kolejnych</div>}</details>
      </div>}
      <p className="small muted">Po kliknięciu „Przywróć” kopia jest najpierw odtwarzana i przeliczana na osobnych, tymczasowych danych. Dopiero gdy to się uda, zastępuje dane na urządzeniu. Przed przywróceniem możesz wyeksportować obecne dane jako drogę powrotu.</p>
      {err && <p className="small">⚠ {err} Dane na urządzeniu bez zmian.</p>}
      <button onClick={async () => downloadBackup('portfel_przed_przywroceniem')}>Eksportuj obecne dane</button>{' '}
      <button className="danger" disabled={busy} onClick={async () => {
        setBusy(true); setErr(null)
        try { const t = await restoreBackup(r.data, { v1Settings: v1, missing: miss }); onClose(t.notes) } catch (x: any) { setErr(x.message); setBusy(false) }
      }}>{busy ? 'Sprawdzam kopię na osobnych danych…' : 'Przywróć'}</button>{' '}
      <button disabled={busy} onClick={() => onClose()}>Anuluj</button>
    </div>
  )
}

/** Po przywróceniu kopii bez ustawień: wyniki zależne od parametrów wymagają sprawdzenia. */
export function SettingsCheckBanner() {
  const flag = useLive(() => getMeta('settingsUnconfirmed', false))
  if (!flag) return null
  return (
    <div className="card warn small">⚠ Przywrócona kopia nie zawierała ustawień. Wyniki zależne od stawki podatku, JDG, kwalifikacji OKI, klasyfikacji i kursów zapasowych wymagają sprawdzenia (zakładki IKE/IKZE i Więcej).{' '}
      <button onClick={() => db.meta.delete('settingsUnconfirmed')}>Sprawdziłem, ustawienia są poprawne</button></div>
  )
}
const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']

/** Rachunki: ręczne dodanie, zmiana nazwy i opakowania, archiwum (plan B1). */
/** Nazwa własna rachunku: tylko do wyświetlania (klucz rachunku i dopasowanie importu się nie zmieniają); zapis przy opuszczeniu pola, pusta nazwa wraca do poprzedniej. */
function AccountName({ a }: { a: Account }) {
  const [v, setV] = useState(a.label)
  useEffect(() => setV(a.label), [a.label])
  const save = async () => { const t = v.trim(); if (!t) { setV(a.label); return } if (t !== a.label) await db.accounts.update(a.key, { label: t }) }
  return (
    <label className="grow" title={`Nazwa wyświetlana wszędzie w aplikacji. Rachunek w imporcie: ${a.broker}${a.number ? ' ' + a.number : ''}`}>
      <input value={v} aria-label={`Nazwa rachunku ${a.broker} ${a.number}`.trim()} placeholder="Nazwa rachunku" onChange={e => setV(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      <div className="small muted">{a.broker}{a.number ? ` · ${a.number}` : ''}</div>
    </label>)
}

function AccountsCard({ accounts, m }: { accounts: Account[]; m: Model | null }) {
  // #74: wejście z pierwszego widoku („Dodaj rachunek ręcznie”) otwiera formularz od razu i przewija do niego
  const [adding, setAdding] = useState(() => { const v = accountFormRequest.open; accountFormRequest.open = false; return v })
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => { if (adding) card.current?.scrollIntoView({ block: 'start' }) }, [])
  const [f, setF] = useState({ broker: '', label: '', number: '', currency: 'PLN', wrapper: 'Zwykły' as Account['wrapper'] })
  const [err, setErr] = useState<string | null>(null)
  const [asking, setAsking] = useState<{ a: Account; left: AccountState } | null>(null)
  const [stateFor, setStateFor] = useState<string | null>(null)
  const active = accounts.filter(a => !a.archived), archived = accounts.filter(a => a.archived)
  const add = async () => {
    try {
      const k = newAccountKey(f.broker, f.number, new Set(accounts.map(a => a.key)))
      await db.accounts.add({ ...k, label: f.label.trim() || `${k.broker} ${f.currency}`, wrapper: f.wrapper, wrapperSet: true, currency: f.currency, manual: true })
      setAdding(false); setErr(null); setF({ ...f, broker: '', label: '', number: '' })
    } catch (e: any) { setErr(e.message) }
  }
  const [stateDirty, setStateDirty] = useState(false)
  /** Przejście do innego rachunku (albo zamknięcie) przy niezapisanych zmianach wymaga zgody użytkownika. */
  const openState = (key: string | null) => {
    if (stateFor && stateDirty && !confirm('W formularzu stanu są niezapisane zmiany. Porzucić je?')) return
    setStateDirty(false); setStateFor(key)
  }
  const archive = async (a: Account) => {
    if (!m) return // model jeszcze się liczy – bez stanu rachunku nie archiwizujemy na ślepo
    // #27 B: ten sam stan rachunku co na pulpicie (także pozycje i saldo z raportu, bilans otwarcia w papierach)
    const left = accountState(m, a.key)
    if (!left.empty) setAsking({ a, left })
    else await db.accounts.update(a.key, { archived: new Date().toISOString().slice(0, 10) })
  }
  return (
    <div className="card" id="rachunki" ref={card}><h3>Rachunki</h3>
      {active.map(a => (
        <div key={a.key} className="row">
          <AccountName a={a} />
          <select aria-label={`Rodzaj rachunku ${a.label}`} value={a.wrapper} onChange={e => db.accounts.update(a.key, { wrapper: e.target.value as any, wrapperSet: true })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select>
          <button onClick={() => openState(stateFor === a.key ? null : a.key)} title="Wpisz papiery, aktywa i gotówkę na wybrany dzień">Stan na dzień</button>
          <button disabled={!m} onClick={() => archive(a)} title="Przenieś do archiwum – historia zostaje">Archiwizuj</button>
        </div>))}
      {/* #49: osobna instancja formularza dla każdego rachunku (key) – stan pól nie przechodzi z rachunku na rachunek */}
      {stateFor && accounts.find(a => a.key === stateFor) && <ManualReportForm key={stateFor} a={accounts.find(a => a.key === stateFor)!} onDirty={setStateDirty} onDone={() => { setStateDirty(false); setStateFor(null) }} />}
      {!active.length && <p className="small muted">Brak rachunków. Zaimportuj plik od brokera albo dodaj rachunek ręcznie.</p>}
      {asking && <div className="held small">
        <p>Na rachunku <b>{asking.a.label}</b> coś jeszcze zostało{asking.left.report ? ` (stan z ${date(asking.left.report.asOf)}, ${asking.left.report.source})` : ' (według historii operacji)'}:</p>
        <ul>
          {asking.left.positions.map((p, i) => <li key={i}>{p.name} × {p.quantity}{p.value === null ? ' – wartość nieznana (brak ceny)' : ` – ${zl(p.value)}`}</li>)}
          {asking.left.cash.map(c => <li key={c.currency}>gotówka: {c.amount.toLocaleString('pl-PL', { minimumFractionDigits: 2 })} {c.currency}</li>)}
          {asking.left.cashUnknown && <li>gotówka nieznana – raport nie podaje salda</li>}
        </ul>
        <p className="muted">Po archiwizacji ta wartość dalej liczy się w sumie portfela, ale rachunek nie przyjmuje nowych operacji. Zwykle lepiej najpierw dopisać sprzedaż lub wypłatę.</p>
        <button onClick={() => setAsking(null)}>Anuluj</button>{' '}
        <button className="danger" onClick={async () => { await db.accounts.update(asking.a.key, { archived: new Date().toISOString().slice(0, 10) }); setAsking(null) }}>Archiwizuj mimo to</button>
      </div>}
      {!adding ? <button onClick={() => setAdding(true)}>+ Dodaj rachunek</button> : <div className="form">
        <div className="two">
          <label>Instytucja<input value={f.broker} onChange={e => setF({ ...f, broker: e.target.value })} placeholder="np. Bossa, Revolut, bank" /></label>
          <label>Nazwa<input value={f.label} onChange={e => setF({ ...f, label: e.target.value })} placeholder="np. Konto emerytalne" /></label>
        </div>
        <div className="three">
          <label>Numer (opcjonalnie)<input value={f.number} onChange={e => setF({ ...f, number: e.target.value })} placeholder="końcówka wystarczy" /></label>
          <label>Waluta<select value={f.currency} onChange={e => setF({ ...f, currency: e.target.value })}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>
          <label>Opakowanie<select value={f.wrapper} onChange={e => setF({ ...f, wrapper: e.target.value as any })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select></label>
        </div>
        {err && <p className="small">⚠ {err}</p>}
        <button className="primary" onClick={add}>Zapisz rachunek</button>{' '}<button onClick={() => { setAdding(false); setErr(null) }}>Anuluj</button>
        <p className="small muted">Numer jest potrzebny tylko po to, żeby późniejszy import od tego brokera trafił na ten sam rachunek (wpisz pełny numer z wyciągu).</p>
      </div>}
      {archived.length > 0 && <details className="small"><summary>Archiwum ({archived.length})</summary>
        {archived.map(a => <div key={a.key} className="row"><span>{a.label} · od {a.archived}</span><button onClick={() => db.accounts.update(a.key, { archived: undefined })}>Przywróć</button></div>)}
        <p className="muted">Historia rachunków z archiwum zostaje w podatku, wynikach i wykresach. Nie można dodawać na nich nowych operacji.</p>
      </details>}
      <p className="small muted">Opakowanie decyduje o podatku: IKE/IKZE/OKI nie wchodzą do PIT-38.</p>
    </div>
  )
}

/** Ręczny stan rachunku na dzień (plan B2): papiery wg jednostek, aktywa wg kwoty, wolne środki. */
function ManualReportForm({ a, onDone, onDirty }: { a: Account; onDone: () => void; onDirty?: (dirty: boolean) => void }) {
  const cur = useLive(async () => (await db.snapshots.get(a.key)) ?? null, [a.key])
  const [asOf, setAsOfRaw] = useState(new Date().toISOString().slice(0, 10))
  const [rows, setRowsRaw] = useState<ManualRow[] | null>(null)
  const [cash, setCashRaw] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const touch = () => onDirty?.(true)
  const setRows = (r: ManualRow[]) => { setRowsRaw(r); touch() }
  const setCash = (v: string) => { setCashRaw(v); touch() }
  const setAsOf = (v: string) => { setAsOfRaw(v); touch() }
  useEffect(() => {
    if (cur === undefined || rows) return
    if (cur && cur.account !== a.key) return // nigdy nie wypełniaj formularza stanem innego rachunku
    setRowsRaw(rowsFrom(cur ?? undefined)); if (cur?.cash !== undefined) setCashRaw(String(cur.cash))
  }, [cur])
  if (!rows) return <p className="small muted">Wczytuję stan rachunku {a.label}…</p>
  const ccy = a.currency ?? 'PLN'
  const blankRow = (kind: ManualRow['kind']): ManualRow => ({ kind, symbol: '', name: '', quantity: kind === 'amount' ? 1 : 0, price: null, currency: ccy, cost: null })
  const upd = (i: number, k: keyof ManualRow, v: any) => setRows(rows.map((r, j) => j === i ? { ...r, [k]: v } : r))
  const num = (v: string) => v.trim() === '' ? null : +v.replace(',', '.')
  const prevForeign = foreignPrevious(cur)
  const save = async () => {
    try {
      await db.transaction('rw', db.snapshots, db.prices, async () => {
        // stan czytany w tej samej transakcji co zapis: poprzednik zawsze należy do tego rachunku
        const now = (await db.snapshots.get(a.key)) ?? undefined
        if (now && now.account !== a.key) throw new Error('Zapisany stan należy do innego rachunku – przerwano bez zmian.')
        const s = buildManualReport(a, asOf, rows, num(cash), now && foreignPrevious(now) ? { ...now, previous: undefined } : now)
        if (s.account !== a.key || (s.previous && s.previous.account !== a.key)) throw new Error('Niezgodny rachunek stanu – przerwano bez zmian.')
        await db.snapshots.put(s)
        for (const p of snapshotPrices(s)) {
          const old = await db.prices.get(p.symbol)
          if (!old || old.asOf <= s.asOf || old.source === 'ręcznie') await db.prices.put({ symbol: p.symbol, price: p.price, currency: p.currency, asOf: s.asOf, source: 'ręcznie' })
        }
      })
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  const restore = async () => {
    try {
      await db.transaction('rw', db.snapshots, db.prices, async () => {
        const now = await db.snapshots.get(a.key)
        const p = now?.previous
        if (!p) throw new Error('Brak poprzedniego stanu.')
        if (p.account !== a.key) throw new Error('Poprzedni stan należy do innego rachunku – nie można go przywrócić.')
        await db.snapshots.put(p)
        for (const x of snapshotPrices(p)) {
          const old = await db.prices.get(x.symbol)
          // nie cofamy ceny nowszej niż przywracany stan, jeśli pochodzi z innego źródła niż cofany zapis
          if (!old || old.asOf <= p.asOf || (old.source === 'ręcznie' && old.asOf === now!.asOf)) await db.prices.put({ symbol: x.symbol, price: x.price, currency: x.currency, asOf: p.asOf, source: p.manual ? 'ręcznie' : p.broker })
        }
      })
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="held form">
      <h3>Stan rachunku {a.label} na dzień</h3>
      {cur && <p className="small muted">Obecny stan: {date(cur.asOf)}{cur.manual ? ' (wpisany ręcznie)' : ` (raport ${cur.broker})`}. Zapis zastąpi go nowym{cur.previous && !prevForeign ? '; poprzedni można przywrócić' : ''}.</p>}
      <label>Dzień<input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} /></label>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Rodzaj</th><th className="l">Symbol</th><th className="l">Nazwa</th><th>Jednostki</th><th>Cena / kwota</th><th>Waluta</th><th>Koszt (zł)</th><th></th></tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}>
          <td className="l">{r.kind === 'amount' ? 'kwota' : 'jednostki'}</td>
          <td>{r.kind === 'amount' ? <span className="muted" title="Aktywo wyceniane kwotą ma własny identyfikator – nie łączy się z papierem o podobnej nazwie">{r.symbol && !isAssetId(r.symbol) ? r.symbol : '—'}</span>
            : <input value={r.symbol} onChange={e => upd(i, 'symbol', e.target.value)} placeholder="np. CDR.PL" />}</td>
          <td><input value={r.name} onChange={e => upd(i, 'name', e.target.value)} placeholder={r.kind === 'amount' ? 'np. Lokata 6M' : ''} /></td>
          <td>{r.kind === 'units' ? <input type="number" value={r.quantity || ''} onChange={e => upd(i, 'quantity', +e.target.value)} /> : '—'}</td>
          <td><input type="number" value={r.price ?? ''} placeholder="brak ceny" onChange={e => upd(i, 'price', num(e.target.value))} /></td>
          <td><select value={r.currency} onChange={e => upd(i, 'currency', e.target.value)}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></td>
          <td><input type="number" value={r.cost ?? ''} placeholder="nieznany" onChange={e => upd(i, 'cost', num(e.target.value))} /></td>
          <td><button onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button></td>
        </tr>)}
      </tbody></table></div>
      <button onClick={() => setRows([...rows, blankRow('units')])}>+ Papier (jednostki × cena)</button>{' '}
      <button onClick={() => setRows([...rows, blankRow('amount')])}>+ Aktywo (kwota)</button>
      <label>Wolne środki w zł (puste = nie wiem)<input type="number" value={cash} onChange={e => setCash(e.target.value)} /></label>
      {ccy !== 'PLN' && <p className="small muted">Gotówkę w {ccy} wpisz jako aktywo (kwota) w walucie {ccy}.</p>}
      <p className="small muted">Bez ceny wartość pozycji jest nieznana (nie zero). Bez kosztu wynik na pozycji jest nieznany. Gdy później dopiszesz operacje, aplikacja uzgodni je z tym stanem na wskazany dzień.</p>
      {err && <p className="small">⚠ {err}</p>}
      <button className="primary" onClick={save}>Zapisz stan</button>{' '}
      {cur?.previous && !prevForeign && <button onClick={restore}>Przywróć poprzedni ({date(cur.previous.asOf)})</button>}{' '}
      <button onClick={onDone}>Anuluj</button>
      {prevForeign && <p className="small warn">⚠ Zapisany „poprzedni stan” tego rachunku pochodzi z innego rachunku (skutek naprawionego już błędu formularza) i nie można go przywrócić. Sprawdź obecny stan obu rachunków; właściwe wartości odzyskasz z wcześniejszej kopii zapasowej albo wpisując je ponownie.</p>}
    </div>
  )
}

/** #9 B: bieżąca wycena rachunku obok ostatniego stanu z raportu (data, źródło, papiery + gotówka). Do kontroli – nie sumujemy. */
export function ReportStates({ m, keep, perf }: { m: Model; keep: (a: string) => boolean; perf: Performance }) {
  const rows = m.snapshots.filter(s => keep(s.account) && m.accounts.has(s.account)).map(s => {
    const r = reportState(s, m.engine, m.fx)
    const hs = m.holdings.filter(h => h.account === s.account)
    const now = hs.reduce((t, h) => t + (h.value ?? 0), 0) + perf.cash.filter(c => c.account === s.account).reduce((t, c) => t + c.pln, 0)
    return { s, r, now, missing: hs.filter(h => h.value === null).length }
  })
  const srt = useSort(rows, { rachunek: x => m.engine.label(x.s.account), raport: x => x.s.asOf, papiery: x => x.r.securities ?? x.r.securitiesKnown, gotowka: x => x.r.cash, razem: x => x.r.total, teraz: x => x.now })
  if (!rows.length) return null
  return (
    <details className="card"><summary><b>Stan z ostatnich raportów</b> <span className="small muted">– do porównania z bieżącą wyceną, nie dodaje się do sumy</span></summary>
      <div className="scroll"><table className="t small"><thead><tr>{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('raport', 'Raport', 'l')}{srt.th('papiery', 'Papiery')}{srt.th('gotowka', 'Gotówka')}{srt.th('razem', 'Razem z raportu')}{srt.th('teraz', 'Wycena bieżąca')}</tr></thead>
        <tbody>{srt.rows.map(({ s, r, now, missing }) => <tr key={s.account}>
          <td className="l">{m.engine.label(s.account)}</td>
          <td className="l">{s.manual ? 'stan ręczny' : s.broker} · {date(s.asOf)}</td>
          <td className="r">{r.securities === null ? `${zl(r.securitiesKnown)} + brak ceny` : zl(r.securities)}</td>
          <td className="r">{r.cash === null ? 'nieznana' : zl(r.cash)}</td>
          <td className="r">{r.total === null ? '—' : zl(r.total)}</td>
          <td className="r">{zl(now)}{missing > 0 && <div className="muted">bez {missing} poz.</div>}</td>
        </tr>)}</tbody></table></div>
      <p className="small muted">Wartości z raportu w zł po kursie NBP z dnia raportu. Różnica między raportem a bieżącą wyceną to nie tylko zmiana cen – także wpłaty, wypłaty i transakcje po dacie raportu.</p>
    </details>
  )
}
