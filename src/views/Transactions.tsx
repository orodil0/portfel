import { csvFile } from '../core/csvOut'
import { canCloseManually, manualClose, manualReason, MANUAL_REASON_MIN } from '../core/issueClose'
import { symLabel } from '../core/assetId'
import { useEffect, useMemo, useRef, useState } from 'react'
import { activeAccounts } from '../core/accounts'
import { FLIPPABLE, fromLocalInput, oppositeSign, signedAmount, splitCashFields, toLocalInput, txProblems, handMark } from '../core/validate'
import { SignCheckCard } from '../ui/SignCheck'
import { YearEdgeCard } from '../ui/YearEdge'
import { db, getMeta } from '../db'
import { useLive, type Model } from '../model'
import { TX_PL, TX_TYPES, type ImportIssue, type Tx, type TxType } from '../core/types'
import { n2, qty, date } from '../fmt'
import { offerUndo } from '../ui/Undo'
import { defaultAccount } from '../core/txDefaults'
import { accountState } from '../core/accountState'
import { waitUntil, maxTxId } from '../core/waitUntil'
import { purchaseShortfall, type Shortfall } from '../core/purchaseCash'
import { download } from './shared'
import { sanitizeFilters } from '../core/viewState'
import { readStore, writeStore } from '../ui/viewStore'
import { buildIndex, search, NO_FILTERS, SOURCE_PL, type Filters } from '../core/txSearch'
import { classify, type Cls } from '../core/classify'
import { TxFilters, activeChips, clearFilters } from '../ui/TxFilters'
import { useWide } from '../ui/useWide'
import { BadQuotesCard } from '../ui/QuoteJumps'

/* ------------------------------------------------------------------ transakcje */
const PAGE = 100
const TX_KEY = 'portfel:tx'
export const blank = (account: string): Tx => ({ account, date: new Date().toISOString(), type: 'BUY', symbol: '', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })

/** A08: usuwa operację i przez kilka sekund pozwala ją przywrócić (z tym samym identyfikatorem). */
export async function deleteTx(id: number) {
  const row = await db.tx.get(id)
  if (!row) return
  await db.tx.delete(id)
  offerUndo(`Usunięto: ${TX_PL[row.type]}${row.symbol ? ' ' + row.symbol : ''} z ${row.date.slice(0, 10).split('-').reverse().join('.')}`, () => db.tx.put(row))
}

const FIELD_PL: Partial<Record<keyof Tx, string>> = { account: 'rachunek', type: 'typ', date: 'data', symbol: 'symbol', name: 'nazwa', currency: 'waluta', quantity: 'ilość', price: 'cena', fee: 'prowizja', amount: 'kwota', note: 'notatka' }
const sameValue = (a: unknown, b: unknown) => (a ?? '') === (b ?? '')

/**
 * #266: zapisuje na bieżącym wierszu tylko pola zmienione w formularzu (`before` → `after`). Reszta wiersza, w tym potwierdzenia
 * importów, zostaje taka jak w bazie. `opened` – wiersz z chwili otwarcia: zmiana tego samego pola w międzyczasie zatrzymuje zapis.
 */
export async function saveEdit(id: number, opened: Tx | undefined, before: Tx, after: Tx): Promise<Tx> {
  return db.transaction('rw', db.tx, async () => {
    const cur = await db.tx.get(id)
    if (!cur) throw new Error('Nie zapisano: tego wpisu już nie ma (usunięty w międzyczasie).')
    const keys = new Set((Object.keys(FIELD_PL) as (keyof Tx)[]).filter(k => !sameValue(before[k], after[k])))
    // zmiana typu przesądza o wszystkich liczbach wpisu
    if (keys.has('type')) for (const k of ['quantity', 'price', 'fee', 'amount'] as const) keys.add(k)
    // #107: zapis podziału zeruje kwotę, cenę i prowizję (formularz o tym ostrzega)
    if (after.type === 'SPLIT') for (const k of ['price', 'fee', 'amount'] as const) if (cur[k]) keys.add(k)
    const changed = [...keys].filter(k => !sameValue(cur[k], after[k]))
    const clash = changed.filter(k => !sameValue(cur[k], opened?.[k]))
    if (clash.length) throw new Error(`Nie zapisano: od otwarcia formularza ten wpis zmienił się gdzie indziej (${clash.map(k => FIELD_PL[k]).join(', ')}). Zamknij formularz i otwórz wpis ponownie.`)
    if (!changed.length) return cur
    const patch = { ...Object.fromEntries(changed.map(k => [k, after[k]])), ...handMark(cur) }
    await db.tx.update(id, patch)
    return { ...cur, ...patch }
  })
}

export function TxForm({ m, init, onDone, onSaved }: { m: Model; init: Tx; onDone: () => void; onSaved?: (id: number, row: Tx) => void }) {
  const stored = init.at ?? init.date // #52: formularz pracuje na zapisie z bazy, nie na czasie przeliczonym przez model
  const [t, setT] = useState<Tx>(() => ({ ...init, at: undefined, date: toLocalInput(stored), ...(!init.id && m.accounts.get(init.account)?.currency && init.currency === 'PLN' ? { currency: m.accounts.get(init.account)!.currency! } : {}) }))
  // zalecenie 01: waluta nowej operacji podąża za rachunkiem, dopóki użytkownik nie zmieni jej ręcznie
  const [ccyTouched, setCcyTouched] = useState(false)
  // zakup ponad wolne środki: pytamy, zamiast zapisać po cichu (np. wpłata nie jest jeszcze widoczna w portfelu)
  const [short, setShort] = useState<Shortfall | null>(null)
  // model liczy się asynchronicznie po zapisie do bazy: zanim sprawdzimy gotówkę, czekamy, aż uwzględni ostatnią zapisaną operację (inaczej drugi zakup z rzędu liczyłby na starym saldzie)
  const latest = useRef(m); latest.current = m
  // #266: wiersz z bazy i stan formularza z chwili otwarcia – do nich porównujemy przy zapisie
  const [opened] = useState(() => (init.id ? db.tx.get(init.id) : Promise.resolve(undefined)))
  const [first] = useState(() => t)
  const freshModel = async (): Promise<Model> => {
    const last = (await db.tx.orderBy(':id').last())?.id
    if (last !== undefined) await waitUntil(() => maxTxId(latest.current.tx) >= last)
    return latest.current
  }
  const set = (k: keyof Tx, v: any) => { setShort(null); if (k === 'currency') setCcyTouched(true); setT(k === 'account' && !t.id && !ccyTouched && m.accounts.get(v)?.currency ? { ...t, account: v, currency: m.accounts.get(v)!.currency! } : { ...t, [k]: v }) }
  const target = m.accounts.get(t.account)
  const cashType = !['BUY', 'SELL', 'SPLIT'].includes(t.type), split = t.type === 'SPLIT'
  const [err, setErr] = useState<string | null>(null)
  // A01: kwotę wpisuje się zawsze bez znaku – znak wynika z typu; „zwrot lub korekta” odwraca go tam, gdzie to dozwolone, przelew ma kierunek
  const flippable = FLIPPABLE.includes(t.type), transfer = t.type === 'TRANSFER'
  const [flip, setFlip] = useState(() => FLIPPABLE.includes(init.type) && oppositeSign(init))
  const [out, setOut] = useState(() => init.amount < 0)
  const [firstSign] = useState(() => ({ flip, out }))
  const signed = (type: TxType, v: number, s: { flip: boolean; out: boolean }) => (type === 'TRANSFER' ? Math.abs(v) * (s.out ? -1 : 1) : signedAmount(type, v, s.flip))
  const amountOf = (v: number) => signed(t.type, v, { flip, out })
  /** Wiersz, jaki wynika ze stanu formularza. */
  const rowOf = (s: Tx, sign: { flip: boolean; out: boolean }): Tx => {
    const { at: _at, ...clean } = s
    const isSplit = s.type === 'SPLIT', isCash = !['BUY', 'SELL', 'SPLIT'].includes(s.type)
    // #52: bez zmiany czasu zostaje oryginalny znacznik
    return { ...clean, date: fromLocalInput(s.date, stored), symbol: s.symbol?.trim() || undefined, name: s.name || s.symbol?.trim(), ...(isSplit ? { price: 0, fee: 0, amount: 0 } : isCash ? { amount: signed(s.type, s.amount, sign) } : {}) }
  }
  const effect = amountOf(t.amount || 1) < 0 ? 'zmniejszy gotówkę na rachunku' : 'zwiększy gotówkę na rachunku'
  // #107: podział nie przechowuje kwoty, ceny ani prowizji – zanim zapis je wyzeruje, pokazujemy, co zniknie
  const zeroed = split ? splitCashFields(t as unknown as Record<string, unknown>) : []
  const save = async (opt: { top?: boolean; skipCash?: boolean } = {}) => {
    try {
      // #51: ta sama walidacja co przy imporcie i w kopii
      const row = rowOf(t, { flip, out })
      const probs = txProblems(row as unknown as Record<string, unknown>)
      if (probs.length) throw new Error(`Nie zapisano: ${probs.join(', ')}.`)
      if (!t.id && m.accounts.get(t.account)?.archived) throw new Error('Rachunek jest w archiwum – przywróć go w Dane i ustawienia › Rachunki, żeby dodać operację.')
      if (!t.id && !opt.skipCash && !opt.top) {
        const st = accountState(await freshModel(), t.account), sf = purchaseShortfall(row as unknown as Tx, st.cash, st.cashUnknown)
        if (sf) { setShort(sf); setErr(null); return }
      }
      let id: number, saved: Tx = row
      if (!t.id && opt.top && short) {
        // dopisujemy brakującą wpłatę minutę przed zakupem i zakup – razem albo wcale
        const dep: Tx = { account: t.account, date: new Date(Date.parse(row.date) - 60000).toISOString(), type: 'DEPOSIT', quantity: 0, price: 0, currency: short.currency, fee: 0, amount: short.missing, note: 'uzupełnienie salda przy ręcznym zakupie', source: 'manual' }
        id = await db.transaction('rw', db.tx, async () => { await db.tx.add(dep); return (await db.tx.add({ ...row, source: 'manual' })) as number })
      } else if (t.id) { saved = await saveEdit(t.id, await opened, rowOf(first, firstSign), row); id = t.id }
      else id = await db.tx.add({ ...row, source: 'manual' })
      onSaved?.(id, { ...saved, id } as Tx)
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="card form">
      <h3>{t.id ? 'Edytuj transakcję' : target ? `Nowa transakcja na: ${target.label}` : 'Nowa transakcja'}</h3>
      <label>Rachunek<select value={t.account} onChange={e => set('account', e.target.value)}>
        {!target && <option value="">— Wybierz rachunek —</option>}
        {[...m.accounts.values()].filter(a => !a.archived || a.key === t.account).map(a => <option key={a.key} value={a.key}>{a.label}{a.archived ? ' (archiwum)' : ''}</option>)}</select></label>
      {m.accounts.get(t.account)?.archived && <p className="small warn">Rachunek jest w archiwum. Zmiana jego historii zmienia też podatek i wyniki z przeszłości.</p>}
      <div className="two">
        <label>Typ<select value={t.type} onChange={e => set('type', e.target.value as TxType)}>{TX_TYPES.map(x => <option key={x} value={x}>{TX_PL[x]}</option>)}</select></label>
        <label>Data<input type="datetime-local" value={t.date} onChange={e => set('date', e.target.value)} /></label>
      </div>
      <div className="two">
        <label>Symbol<input value={t.symbol ?? ''} onChange={e => set('symbol', e.target.value)} placeholder="np. CDR.PL, IUSA" /></label>
        <label>Waluta<select value={t.currency} onChange={e => set('currency', e.target.value)}>{['PLN', 'EUR', 'USD', 'GBP', 'CHF'].map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      {split ? <label>Ile nowych akcji za 1 starą (podział 1:10 = 10, scalenie 10:1 = 0,1)<input type="number" inputMode="decimal" value={t.quantity} onChange={e => set('quantity', +e.target.value)} />
        <span className="small muted">Podział zmienia liczbę sztuk we wszystkich partiach kupionych wcześniej na tym rachunku; koszt i daty zakupu zostają. Wpisz datę pierwszego dnia notowań po podziale.</span></label>
      : !cashType ? <div className="three">
        <label>Ilość<input type="number" inputMode="decimal" value={t.quantity} onChange={e => set('quantity', +e.target.value)} /></label>
        <label>Cena<input type="number" inputMode="decimal" value={t.price} onChange={e => set('price', +e.target.value)} /></label>
        <label>Prowizja<input type="number" inputMode="decimal" value={t.fee} onChange={e => set('fee', +e.target.value)} /></label>
      </div> : <><label>Kwota (bez znaku – {effect})<input type="number" inputMode="decimal" min={0} value={Math.abs(t.amount)} onChange={e => set('amount', Math.abs(+e.target.value))} /></label>
        {flippable && <label className="check"><input type="checkbox" checked={flip} onChange={e => setFlip(e.target.checked)} /> Zwrot lub korekta (odwraca znak kwoty)</label>}
        {transfer && <label>Kierunek przelewu<select value={out ? 'out' : 'in'} onChange={e => setOut(e.target.value === 'out')}><option value="in">przychodzący (środki przyszły na rachunek)</option><option value="out">wychodzący (środki wyszły z rachunku)</option></select></label>}</>}
      <label>Notatka<input value={t.note ?? ''} onChange={e => set('note', e.target.value)} /></label>
      {zeroed.length > 0 && <p className="small warn">⚠ Zapis wyzeruje: {zeroed.map(z => `${z.label} ${n2(z.value)} ${t.currency}`).join(', ')}. Podział zmienia tylko liczbę sztuk, więc te wartości już teraz nie wchodzą do wyliczeń. Jeśli to była osobna operacja pieniężna (np. wypłata za ułamki akcji), zanotuj kwotę i dodaj ją osobną operacją – po zapisie nie będzie jej tutaj widać.</p>}
      {err && <p className="small warn">⚠ {err}</p>}
      {short && <div className="held small" id="brak-gotowki" role="alert">
        <p><b>Na rachunku brakuje {n2(short.missing)} {short.currency}.</b> Zakup kosztuje {n2(short.need)} {short.currency}, a wolnych środków w tej walucie jest {n2(short.have)} {short.currency}.</p>
        <p className="muted">Jeśli dokonałeś wpłaty, której nie widać w portfelu, możesz ją teraz dopisać. Albo popraw ilość, cenę lub rachunek.</p>
        <div className="row"><button className="primary" onClick={() => save({ top: true })}>Dopisz wpłatę {n2(short.missing)} {short.currency} i zapisz zakup</button>
          <button onClick={() => save({ skipCash: true })} title="Gotówka na rachunku zejdzie poniżej zera">Zapisz zakup bez wpłaty</button>
          <button onClick={() => setShort(null)}>Popraw dane</button></div></div>}
      <div className="row">
        {t.id && t.source !== 'xtb' && <button className="danger push" onClick={async () => { await deleteTx(t.id!); onDone() }}>Usuń</button>}
        <button className={t.id && t.source !== 'xtb' ? '' : 'push'} onClick={onDone}>Anuluj</button>
        <button className="primary" onClick={() => save()} disabled={!target} title={target ? '' : 'Najpierw wybierz rachunek'}>{t.id || !target ? 'Zapisz' : `Zapisz na ${target.label}`}</button></div>
    </div>
  )
}

const LEVEL_PL: Record<ImportIssue['level'], string> = { error: 'nie zaimportowano', warning: 'zaimportowano – sprawdź', mismatch: 'niezgodność z raportem' }
const STATUS_PL: Record<ImportIssue['status'], string> = { open: 'otwarte', fixed: 'poprawione', ignored: 'pominięte' }
const setStatus = (i: ImportIssue, status: ImportIssue['status'], why: string) =>
  db.issues.update(i.id!, { status, manual: undefined, history: [...(i.history ?? []), { at: new Date().toISOString(), status, why }] })

/** #240 C: „to ta sama sprawa” zostawia wcześniejszą decyzję i usuwa powtórzenie. */
const sameCase = (dup: ImportIssue) => db.transaction('rw', db.issues, async () => {
  const first = await db.issues.where('key').equals(dup.maybe!).first()
  if (!first) return
  await db.issues.update(first.id!, { history: [...(first.history ?? []), { at: new Date().toISOString(), status: first.status, why: 'ten sam plik potwierdzony przez Ciebie' }] })
  await db.issues.delete(dup.id!)
})

/** Rejestr problemów importu: co nie weszło albo nie zgadza się z raportem, i gdzie tego szukać w pliku. */
function Issues({ m, onFix }: { m: Model; onFix: (i: ImportIssue) => void }) {
  const all = useLive(() => db.issues.toArray()) ?? []
  const [show, setShow] = useState<'open' | 'all'>('open')
  const [closing, setClosing] = useState<number | null>(null)
  const [why, setWhy] = useState('')
  if (!all.length) return null
  const open = all.filter(i => i.status === 'open')
  const list = (show === 'open' ? open : all).sort((a, b) => (a.file + a.where).localeCompare(b.file + b.where, 'pl', { numeric: true }))
  const exportCsv = () => download('rejestr_importu.csv', csvFile(['plik', 'broker', 'rachunek', 'miejsce w pliku', 'data', 'papier', 'kwota', 'waluta', 'rodzaj', 'powód', 'treść wiersza', 'status', 'import'],
    all.map(i => [i.file, i.broker, i.account ? m.engine.label(i.account) : '', i.where, i.date?.slice(0, 10), i.symbol, i.amount, i.currency, LEVEL_PL[i.level], i.reason, i.raw, STATUS_PL[i.status], i.at.slice(0, 16)])), 'text/csv')
  return (
    <div className={`card${open.length ? ' warn' : ''}`}>
      <div className="row"><h3>Do poprawy ({open.length})</h3>
        <select value={show} onChange={e => setShow(e.target.value as any)}><option value="open">otwarte</option><option value="all">wszystkie ({all.length})</option></select>
        <button onClick={exportCsv}>Eksport CSV</button></div>
      {!list.length && <p className="small muted">Brak otwartych problemów.</p>}
      {list.slice(0, 100).map(i => (
        <div key={i.id} className="issue small">
          <div><b>{LEVEL_PL[i.level]}</b>{i.status !== 'open' && <> · {STATUS_PL[i.status]}</>}{i.status === 'fixed' && i.manual && <> <span className="chip" data-manual title="Zamknięte ręcznie z podanym powodem, bez transakcji i bez potwierdzenia przez import">ręcznie</span></>} · {i.reason}</div>
          <div className="muted">{i.file} · {i.where}{i.date ? ` · ${date(i.date)}` : ''}{i.symbol ? ` · ${symLabel(i.symbol)}` : ''}{i.amount !== undefined ? ` · ${n2(i.amount)} ${i.currency ?? ''}` : ''}</div>
          <code className="raw">{i.raw}</code>
          {i.status === 'open' && all.filter(x => x.key === i.maybe).map(first => <div key={first.id} data-maybe>
            <div>Pliku nie dało się odczytać, więc nie da się potwierdzić, czy to ten sam co we wpisie z {date(first.at)} ({STATUS_PL[first.status]}, {first.where}).</div>
            <div className="row"><button onClick={() => sameCase(i)}>To ta sama sprawa</button><button onClick={() => db.issues.update(i.id!, { maybe: undefined })}>To nowa sprawa</button></div>
          </div>)}
          {i.proposal && i.status === 'open' && <div className="small">Propozycja: {TX_PL[i.proposal.type]} {['BUY', 'SELL'].includes(i.proposal.type) ? <>{i.proposal.quantity ? `${qty(i.proposal.quantity)} × ` : ''}{i.proposal.symbol}{i.proposal.quantity ? ` po ${n2(i.proposal.price)} ${i.proposal.currency}` : ' (ilość i cena do uzupełnienia)'}</> : <>{n2(i.proposal.amount)} {i.proposal.currency}</>} z {date(i.proposal.date)}. Nic nie jest dodawane bez Twojej akceptacji – sprawdź datę w formularzu i zapisz.</div>}
          <div className="row">
            {i.status === 'open' ? <>
              {i.account && i.proposal && <button className="primary" onClick={() => onFix(i)}>{i.proposal.label}…</button>}
              {i.account && !i.proposal && <button onClick={() => onFix(i)}>{i.level === 'warning' ? 'Dodaj korektę' : 'Dodaj transakcję'}</button>}
              {canCloseManually(i) && <button data-manual-open onClick={() => { setClosing(i.id!); setWhy('') }}>Poprawione poza aplikacją…</button>}
              <button onClick={() => setStatus(i, 'ignored', 'pominięte przez Ciebie')}>Pomiń</button>
            </> : <button onClick={() => setStatus(i, 'open', 'otwarte ponownie przez Ciebie')}>Otwórz ponownie</button>}
            {closing === i.id && i.status === 'open' && <form className="issue-close" data-manual-form onSubmit={async e => {
              e.preventDefault()
              const p = manualClose(i, why)
              if (!p) return
              await db.issues.update(i.id!, p); setClosing(null)
            }}>
              <label className="small">Co zostało poprawione i gdzie? <input autoFocus value={why} maxLength={200} onChange={e => setWhy(e.target.value)} placeholder="np. operacja dopisana ręcznie 12.03" aria-describedby={`powod-${i.id}`} /></label>
              <p className="small muted" id={`powod-${i.id}`}>Wpis zostanie zamknięty bez transakcji, z tym powodem w historii i oznaczeniem „ręcznie”. Powód: co najmniej {MANUAL_REASON_MIN} znaki.</p>
              <button className="primary" disabled={!manualReason(why)}>Zamknij wpis</button>{' '}
              <button type="button" onClick={() => setClosing(null)}>Anuluj</button>
            </form>}
            {i.level === 'mismatch' && i.status === 'open' && <span className="small muted" data-mismatch-note>Zamknie się sama, gdy import raportu potwierdzi zgodność.</span>}
            {(i.history?.length ?? 0) > 1 && <details className="small"><summary>Historia ({i.history!.length})</summary>{i.history!.map((h, j) => <div key={j}>{date(h.at)} · {STATUS_PL[h.status]} · {h.why}</div>)}</details>}
          </div>
        </div>))}
    </div>
  )
}

/** Zalecenie 01: jak długo widać potwierdzenie zapisu i wyróżnienie pokazanego wpisu. */
const SAVED_MS = 8000, HIGHLIGHT_MS = 2000
export function Transactions({ m }: { m: Model }) {
  const wide = useWide()
  const [edit, setEdit] = useState<Tx | null>(null)
  const [fixing, setFixing] = useState<ImportIssue | null>(null)
  // #04: filtry i strona zostają w sesji (zmiana zakładki, przeładowanie)
  const [stored] = useState(() => readStore('sessionStorage', TX_KEY))
  const [filters, setFilters] = useState<Filters>(() => { const f = sanitizeFilters(stored, NO_FILTERS); return f.account && !m.accounts.has(f.account) ? { ...f, account: '' } : f })
  const set = (patch: Partial<Filters>) => { setFilters(f => ({ ...f, ...patch })); setPage(1) }
  const acc = filters.account
  // #02: pisanie filtruje po 150 ms; indeks buduje się raz na zmianę danych
  const [typed, setTyped] = useState(filters.q)
  useEffect(() => { if (typed === filters.q) return; const t = setTimeout(() => set({ q: typed }), 150); return () => clearTimeout(t) }, [typed])
  const overrides = useLive(() => getMeta<Record<string, Partial<Cls>>>('classOverrides', {})) ?? {}
  const index = useMemo(() => buildIndex(m.tx, t => {
    const a = m.accounts.get(t.account)
    const cls = !t.symbol ? 'Gotówka' : classify(t.symbol, a?.broker ?? '', t.currency, overrides).assetClass || 'Nieznana'
    return { accountLabel: m.engine.label(t.account), wrapper: a?.wrapper ?? 'Zwykły', cls }
  }), [m, JSON.stringify(overrides)])
  const list = useMemo(() => search(index, filters), [index, filters])
  const classes = useMemo(() => [...new Set(index.map(x => x.cls))].sort((a, b) => a.localeCompare(b, 'pl')), [index])
  const [page, setPage] = useState(() => Math.max(1, sanitizeFilters(stored, { page: 1 }).page || 1))
  useEffect(() => writeStore('sessionStorage', TX_KEY, JSON.stringify({ ...filters, page })), [filters, page])
  const pages = Math.max(1, Math.ceil(list.length / PAGE))
  const current = Math.min(page, pages)
  const onPage = list.slice((current - 1) * PAGE, current * PAGE)
  // zalecenie 01: nowa operacja trafia na rachunek z filtra listy; przy wielu rachunkach bez filtra formularz prosi o wybór
  const first = defaultAccount({ filter: acc, accounts: m.accounts.values() })
  const anyActive = activeAccounts(m.accounts.values()).length > 0
  const [saved, setSaved] = useState<{ id: number; text: string; account: string } | null>(null)
  const [pin, setPin] = useState<number | null>(null), [flash, setFlash] = useState(false)
  const scrollBack = useRef<number | null>(null)
  const open = (t: Tx) => { scrollBack.current = window.scrollY; setEdit(t) }
  const show = () => {
    if (!saved) return
    // wpis musi być na liście: filtr rachunku i wyszukiwarka nie mogą go ukrywać
    setTyped(''); setFilters({ ...NO_FILTERS, account: acc ? saved.account : '' }); setPin(saved.id); scrollBack.current = null
  }
  // powrót z formularza (Zapisz albo Anuluj) w to samo miejsce listy
  useEffect(() => { if (!edit && scrollBack.current !== null) { window.scrollTo(0, scrollBack.current); scrollBack.current = null } }, [edit])
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(s => s && s.id === saved.id && pin === null ? null : s), SAVED_MS); return () => clearTimeout(t) }, [saved, pin])
  // wyróżnienie gaśnie po chwili od wskazania wpisu; kolejne przeliczenia danych go nie przedłużają
  useEffect(() => {
    if (pin === null) return
    setFlash(true); setSaved(null)
    const t = setTimeout(() => setFlash(false), HIGHLIGHT_MS) // wpis zostaje na liście, gaśnie tylko wyróżnienie
    return () => clearTimeout(t)
  }, [pin])
  // przewinięcie do wskazanego wpisu RAZ – gdy tylko pojawi się na liście; późniejsze przeliczenia modelu nie zabierają już ekranu
  const scrolled = useRef<number | null>(null)
  // wskazany wpis: przechodzimy na jego stronę
  useEffect(() => {
    if (pin === null || scrolled.current === pin) return
    const i = list.findIndex(t => t.id === pin)
    if (i >= 0) setPage(Math.floor(i / PAGE) + 1)
  }, [pin, list])
  useEffect(() => {
    if (pin === null) { scrolled.current = null; return }
    if (scrolled.current === pin) return
    const el = document.getElementById(`tx-${pin}`)
    if (el) { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); scrolled.current = pin }
  }, [pin, current, list])
  const chips = activeChips(filters, a => m.engine.label(a))
  if (edit) return <TxForm m={m} init={edit} onDone={() => { setEdit(null); setFixing(null) }}
    onSaved={(id, row) => {
      setPin(null)
      setSaved({ id, account: row.account, text: `Zapisano: ${TX_PL[row.type]}${row.symbol ? ' ' + row.symbol : ''} · ${['BUY', 'SELL'].includes(row.type) ? `${qty(row.quantity)} × ${n2(row.price)} ${row.currency}` : row.type === 'SPLIT' ? '' : `${n2(row.amount)} ${row.currency}`} na ${m.accounts.get(row.account)?.label ?? row.account}` })
      if (fixing) db.issues.update(fixing.id!, { status: 'fixed', fixTxId: id, history: [...(fixing.history ?? []), { at: new Date().toISOString(), status: 'fixed', why: 'poprawione transakcją z propozycji' }] }) }} />
  const fix = (i: ImportIssue) => {
    setFixing(i)
    if (i.proposal) { const { label, ...p } = i.proposal; open({ ...p, account: i.account!, note: p.note?.includes(i.file) ? p.note : `${p.note} · ${i.file}` }); return }
    open({ ...blank(i.account && m.accounts.has(i.account) ? i.account : first ?? ''), type: i.amount !== undefined && !i.symbol ? (i.amount < 0 ? 'FEE' : 'DEPOSIT') : 'BUY',
      date: i.date ?? new Date().toISOString(), symbol: i.symbol ?? '', amount: i.amount ?? 0, currency: i.currency ?? 'PLN',
      note: `korekta importu: ${i.file}, ${i.where}` })
  }
  return (
    <>
      <SignCheckCard m={m} keep={() => true} />
      <Issues m={m} onFix={fix} />
      <BadQuotesCard />
      <YearEdgeCard m={m} onShow={t => { setTyped(''); setFilters({ ...NO_FILTERS, account: acc ? t.account : '' }); setSaved(null); setPin(t.id!); scrollBack.current = null }} />
      {saved && <div className="card row saved" role="status"><span>{saved.text}</span>
        <span><button className="small primary" onClick={show}>Pokaż wpis</button>{' '}<button className="small" aria-label="Zamknij potwierdzenie" onClick={() => { setSaved(null); setPin(null) }}>×</button></span></div>}
      {/* 17b: od 1024 px wyszukiwanie i filtry w kolumnie z lewej, lista z prawej; węziej oba pojemniki są przezroczyste dla układu */}
      <div className="hist"><div className="hist-side">
      <div className="card row">
        <input type="search" aria-label="Szukaj operacji" placeholder="Szukaj: rodzaj, symbol, kwota, data…" value={typed} onChange={e => setTyped(e.target.value)} />
        <select aria-label="Rachunek" value={acc} onChange={e => set({ account: e.target.value })}><option value="">Wszystkie rachunki</option>
          {[...m.accounts.values()].map(a => <option key={a.key} value={a.key}>{a.label}{a.archived ? ' (archiwum)' : ''}</option>)}</select>
        <button className="primary" disabled={!anyActive} title={!anyActive ? 'Najpierw dodaj rachunek w Dane i ustawienia (⚙)' : first ? `Nowa operacja na rachunku ${m.accounts.get(first)?.label ?? ''}` : 'Rachunek wybierzesz w formularzu'} onClick={() => open(blank(first ?? ''))}>+ Dodaj</button>
      </div>
      <TxFilters f={filters} set={set} tx={m.tx} classes={classes} count={chips.length} wide={wide} />
      </div><div className="hist-main">
      {chips.length > 0 && <div className="seg" id="tx-chipy">{chips.map(([label, patch]) => <button key={label} aria-label={`Usuń filtr ${label}`} onClick={() => set(patch)}>{label} ✕</button>)}
        <button onClick={() => { setTyped(''); setFilters(clearFilters()); setPage(1) }}>Wyczyść wszystko</button></div>}
      <p className="small muted" id="tx-licznik">Znaleziono {list.length} z {m.tx.length} transakcji. Transakcje z XTB odtwarzane są z eksportów (tylko podgląd).</p>
      {acc && m.accounts.get(acc)?.archived && <p className="small warn">Rachunek „{m.accounts.get(acc)!.label}” jest w archiwum – nowy wpis {first ? `trafi na ${m.accounts.get(first)?.label}` : 'wymaga wyboru innego rachunku w formularzu'}.</p>}
      <div className="card list">
        {!list.length && m.tx.length > 0 && <p>Brak transakcji dla wybranych warunków. <button className="small" onClick={() => { setTyped(''); setFilters(clearFilters()); setPage(1) }}>Wyczyść filtry</button></p>}
        {onPage.map(t => (
          <div key={t.id} id={`tx-${t.id}`} tabIndex={t.id === pin ? -1 : t.source !== 'xtb' ? 0 : undefined} role={t.source !== 'xtb' ? 'button' : undefined}
            aria-label={t.source !== 'xtb' ? `Edytuj: ${[TX_PL[t.type], t.symbol].filter(Boolean).join(' ')} z ${date(t.date)}, ${m.engine.label(t.account)}` : undefined}
            onKeyDown={e => { if (e.target === e.currentTarget && t.source !== 'xtb' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(t) } }}
            className={'row tap' + (t.id === pin && flash ? ' pinned' : '')} onClick={() => t.source !== 'xtb' && open(t)}>
            <div><b>{TX_PL[t.type]} {t.symbol ?? ''}</b><div className="muted small">{date(t.date)} · {m.engine.label(t.account)} · {t.source === 'opening' ? 'bilans otwarcia' : t.source === 'manual' ? 'Ręcznie' : t.source}</div></div>
            <div className="right">{t.type === 'SPLIT' ? <>{t.quantity >= 1 ? `1 : ${+t.quantity.toFixed(4)}` : `${+(1 / t.quantity).toFixed(4)} : 1`}</> : ['BUY', 'SELL'].includes(t.type) ? <>{qty(t.quantity)} × {n2(t.price)} {t.currency}</> : <>{n2(t.amount)} {t.currency}</>}
              {t.type === 'SPLIT' && t.id && t.source !== 'xtb' && <div><button className="small" onClick={e => { e.stopPropagation(); void deleteTx(t.id!) }}>Cofnij podział</button></div>}
              {t.note?.includes('KOSZT = WYCENA') && <div className="small warn">uzupełnij koszt</div>}</div>
          </div>
        ))}
        {pages > 1 && <div className="row" id="tx-strony"><button disabled={current === 1} onClick={() => setPage(current - 1)}>Poprzednia</button>
          <span className="small">Strona {current} z {pages}</span><button disabled={current === pages} onClick={() => setPage(current + 1)}>Następna</button></div>}
      </div>
      </div></div>
    </>
  )
}
