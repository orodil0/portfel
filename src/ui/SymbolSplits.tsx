/** #68 B: ekran rozdziału dwóch walorów zapisanych pod jednym symbolem – przypisanie, różnica przed zapisem, cofnięcie, ręczny start. */
import { useState } from 'react'
import { db, getMeta } from '../db'
import { useLive, type Model } from '../model'
import { confirmCosts, freePartId, previewSymbolSplit, saveSymbolSplit, readSplits, type Choices, type SettingChange, type SplitEffect, type SymbolSplit } from '../symbolSplits'
import { collisions, collisionText, costsToCheck, opKey } from '../core/symbolSplit'
import { INSTRUMENTS_KEY, validIsin, type Instruments } from '../core/instruments'
import { symLabel, isAssetId } from '../core/assetId'
import { fileSymbol } from '../core/paperId'
import { TX_PL, type Snapshot, type Tx } from '../core/types'
import { date, n2, qty, zl } from '../fmt'

type Choice = 'none' | 'keep' | 'part'
const norm = (s: string | undefined) => (s ?? '').trim().toUpperCase()
const load = async () => {
  const [tx, snapshots, splits, instruments, accounts] = await Promise.all([db.tx.toArray(), db.snapshots.toArray(), readSplits(), getMeta<Instruments>(INSTRUMENTS_KEY, {}), db.accounts.toArray()])
  const [costs, dates] = await Promise.all(['reportCosts', 'reportDates'].map(k => getMeta<Record<string, unknown>>(k, {})))
  return { tx, snapshots, splits, instruments, accounts, costs: costs!, dates: dates! }
}
type Data = Awaited<ReturnType<typeof load>>

const positionsOf = (snapshots: Snapshot[]) => snapshots.flatMap(s => s.positions.map(p => ({ account: s.account, p })))
/** Symbole, które można rozdzielić: papiery z operacji i raportów, bez aktywów kwotowych i bez już rozdzielonych. */
function symbolsOf(d: Data) {
  const parts = new Set(Object.values(d.splits).flatMap(s => s.parts.map(p => p.id)))
  const all = [...d.tx.filter(t => t.type === 'BUY' || t.type === 'SELL').map(t => t.symbol), ...positionsOf(d.snapshots).map(x => x.p.symbol)]
  return [...new Set(all.filter((s): s is string => !!s && !isAssetId(s) && !parts.has(s) && !d.splits[s]))].sort()
}

/** Co dane mówią o symbolu: numery ISIN, operacje i rachunki, na których coś nie ma ISIN. */
function factsOf(d: Data, symbol: string) {
  const ops = d.tx.filter(t => t.symbol === symbol && t.source !== 'opening').sort((a, b) => a.date.localeCompare(b.date))
  const positions = positionsOf(d.snapshots).filter(x => x.p.symbol === symbol)
  const isins = [...new Set([...ops.map(t => norm(t.isin)), ...positions.filter(x => !x.p.isinCarried).map(x => norm(x.p.isin)),
    ...(d.instruments[symbol] ?? []).filter(f => f.field === 'isin').map(f => f.value)])].filter(validIsin).sort()
  const bare = [...new Set([...ops.filter(t => !norm(t.isin)).map(t => t.account), ...positions.filter(x => !norm(x.p.isin)).map(x => x.account)])].sort()
  return { ops, isins, bare }
}

const opText = (t: Tx) => `${date(t.date)} ${TX_PL[t.type]}${t.quantity ? ` ${qty(t.quantity)} szt.` : ''}${t.price ? ` po ${n2(t.price)} ${t.currency}` : t.amount ? ` ${n2(t.amount)} ${t.currency}` : ''}`

const settingAt = (key: string, label: (a: string) => string) => key.includes('§') ? `(${label(key.slice(0, key.lastIndexOf('§')))} · ${key.slice(key.lastIndexOf('§') + 1)})` : `(${key})`
const settingValue = (v: unknown): string => v === null || v === undefined ? 'brak' : typeof v === 'number' ? n2(v) : typeof v !== 'object' ? String(v)
  : 'price' in v ? `${n2((v as { price: number }).price)} ${(v as { currency?: string }).currency ?? ''}`.trim() : Object.values(v).filter(x => typeof x !== 'object').join(', ')

function settingLine(c: SettingChange, symbol: string, label: (a: string) => string): string {
  const what = `${c.label} ${settingAt(c.key, label)}`, value = c.setting === 'reportDates' && typeof c.value === 'string' ? date(c.value) : settingValue(c.value)
  if (c.note === 'sum') return `Dla całej pozycji zostanie zapisane: ${what} – ${value} (${c.setting === 'reportDates' ? 'najwcześniejsza z obu walorów' : 'suma obu walorów'}).`
  if (c.note === 'restore') return `Wróci wpisane przed rozdziałem: ${what} – ${value}.${c.stale ? ' Raport pokazuje już inny skład pozycji, więc kwota nie będzie liczona, dopóki jej nie potwierdzisz.' : ''}`
  if (c.note === 'stash') return `Wpisane dla całej pozycji przestanie obowiązywać: ${what} – ${value}. Wpisz dane osobno dla każdego waloru; „Cofnij rozdział” je przywróci.`
  if (c.note === 'outdated') return `Zostanie pominięta nieaktualna kwota: ${what} – ${value}. Dotyczyła innego składu pozycji; obowiązywać będzie kwota wpisana dla obecnego.`
  if (c.note === 'lost') return `Nie wróci kwota wpisana przed rozdziałem: ${what} – ${value}.`
  if (c.note === 'unknown') return `Całej pozycji zabraknie: ${what}. Wpisz po zapisie.`
  return `${c.to ? `Przejdzie pod ${settingAt(c.to, label)}` : 'Zostanie usunięte'}: ${what} – ${value}${'kept' in c ? ` (przy symbolu ${symbol} zostaje ${settingValue(c.kept)})` : ''}.`
}

const pair = (before: string, after: string) => <td className="r" style={{ whiteSpace: 'nowrap' }}><div className="muted">{before}</div><b>{after}</b></td>

function Effect({ e, label, onChoice }: { e: SplitEffect; label: (a: string) => string; onChoice?: (key: string, v: 'part' | 'own') => void }) {
  const keys = [...new Set([...e.holdings.before, ...e.holdings.after].map(r => `${r.account}\n${r.symbol}`))].sort()
  const at = (rows: SplitEffect['holdings']['before'], k: string) => rows.find(r => `${r.account}\n${r.symbol}` === k)
  const year = new Date().getFullYear()
  return (<div className="split-effect">
    <p><b>Skutek przed zapisem</b></p>
    <p className="muted">W każdej komórce: dziś, a pod spodem po zmianie.</p>
    {keys.length === 0 ? <p>Brak otwartych pozycji – zmienia się tylko historia.</p> : <div className="scroll"><table className="t small">
      <thead><tr><th className="l">Pozycja</th><th>Sztuki</th><th>Koszt</th></tr></thead>
      <tbody>{keys.map(k => { const [account, symbol] = k.split('\n') as [string, string], b = at(e.holdings.before, k), a = at(e.holdings.after, k); return <tr key={k}>
        <td className="l"><b>{symbol === e.symbol ? symbol : `${e.symbol} · ${a?.name ?? b?.name ?? symLabel(symbol)}`}</b><div className="muted">{label(account)}</div></td>
        {pair(b ? qty(b.quantity) : '—', a ? qty(a.quantity) : '—')}{pair(b ? (b.cost === null ? 'brak' : zl(b.cost)) : '—', a ? (a.cost === null ? 'brak' : zl(a.cost)) : '—')}</tr> })}</tbody></table></div>}
    {e.years.length === 0 ? <p>Dochód ze sprzedaży i podatek się nie zmieniają.</p> : <div className="scroll"><table className="t small">
      <thead><tr><th className="l">Rok</th><th>Dochód</th><th>Podatek</th></tr></thead>
      <tbody>{e.years.map(y => <tr key={y.year}><td className="l">{y.year}</td>{pair(zl(y.before.income), zl(y.after.income))}{pair(zl(y.before.tax), zl(y.after.tax))}</tr>)}</tbody></table></div>}
    {e.years.some(y => y.year < year) && <p className="warn">⚠ Zmienia się rozliczenie zamkniętego roku ({e.years.filter(y => y.year < year).map(y => y.year).join(', ')}). Jeśli PIT-38 za ten rok jest już złożony, sprawdź, czy wymaga korekty.</p>}
    {e.unassigned.map(u => <p key={u.account} className="warn">⚠ {label(u.account)}: bez przypisania zostaje {u.ops.length} operacji i {u.positions} pozycji z raportu. Liczą się przy symbolu {e.symbol}, a wynik jest niepewny.</p>)}
    {e.openings > 0 && <p>Bilans otwarcia zostanie uzgodniony z raportem osobno dla każdego waloru (wpisów: {e.openings}).</p>}
    {e.openingsToCheck > 0 && <p className="warn">⚠ Wspólny wpis bilansu otwarcia ({e.openingsToCheck}) ma koszt, którego nie da się rozdzielić. Po zapisie sprawdź go w Historii.</p>}
    {e.droppedPrices > 0 && <p className="warn">⚠ Zostaną usunięte zapisane ceny znikającego waloru: {e.droppedPrices}.</p>}
    {e.settings.map(c => <p key={`${c.setting}:${c.key}:${c.note ?? ''}`} className="warn" data-setting={c.setting}>⚠ {settingLine(c, e.symbol, label)}</p>)}
    {e.uncertain.length > 0 && <fieldset data-uncertain><legend>Wpisy dodane w aplikacji – do czego należą?</legend>
      <div className="muted">Ten rozdział pochodzi ze starszej wersji i nie wiadomo, czy te wpisy dotyczą wydzielonego waloru. Osobny papier zachowuje symbol, cenę i ustawienia.</div>
      {e.uncertain.map(u => { const text = `${label(u.account)} · ${u.id} · ${u.tx ? opText(u.tx) : `stan rachunku: ${qty(u.position!.quantity)} szt.`}`
        return <div key={u.key} className="row"><span>{text}</span><select aria-label={`Do czego należy: ${text}`} value={u.choice ?? ''} onChange={ev => onChoice?.(u.key, ev.target.value as 'part' | 'own')}>
          <option value="" disabled>wybierz</option><option value="part">należy do wydzielonego waloru</option><option value="own">osobny papier</option></select></div> })}</fieldset>}
    {e.notInherited.length > 0 && <p className="warn">⚠ Drugi walor nie przejmuje ustawień symbolu {e.symbol}: {e.notInherited.join(', ')}. Ustaw je dla niego osobno.</p>}
  </div>)
}

function Editor({ d, symbol, label, onClose }: { d: Data; symbol: string; label: (a: string) => string; onClose: () => void }) {
  const old = d.splits[symbol]
  const part = old?.parts[0]
  const { ops, isins, bare } = factsOf(d, symbol)
  const [name, setName] = useState(part?.name ?? '')
  const [quote, setQuote] = useState(part?.quote ?? '')
  const [mine, setMine] = useState<string[]>(part?.isins ?? [])
  const toChoice = (v: string | undefined): Choice => (v === undefined ? 'none' : v === '' ? 'keep' : 'part')
  const [accounts, setAccounts] = useState<Record<string, Choice>>(() => Object.fromEntries(Object.entries(old?.accounts ?? {}).map(([k, v]) => [k, toChoice(v)])))
  const [picked, setPicked] = useState<Record<string, Choice>>(() => Object.fromEntries(Object.entries(old?.ops ?? {}).map(([k, v]) => [k, toChoice(v)])))
  const [shown, setShown] = useState<{ next: SymbolSplit; effect: SplitEffect } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const changed = <T,>(set: (v: T) => void) => (v: T) => { set(v); setShown(null); setErr(null) }

  const used = mine.length > 0 || Object.values(accounts).includes('part') || Object.values(picked).includes('part')
  const build = async (): Promise<SymbolSplit> => {
    // identyfikator raz nadany zostaje – od niego zależą ceny i ustawienia drugiego waloru
    const id = part?.id ?? await freePartId(symbol, mine[0] ?? '2')
    const map = (m: Record<string, Choice>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== 'none').map(([k, v]) => [k, v === 'part' ? id : '']))
    return { ...old, symbol, parts: [{ id, name: name.trim(), isins: mine, ...(quote.trim() ? { quote: quote.trim().toUpperCase() } : {}) }, ...(old?.parts.slice(1) ?? [])],
      accounts: map(accounts), ops: map(picked), at: new Date().toISOString() }
  }
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f() } catch (e) { setShown(null); setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) } }
  const preview = () => run(async () => { const next = await build(); setShown({ next, effect: await previewSymbolSplit(symbol, next) }) })
  const save = () => run(async () => { await saveSymbolSplit(symbol, shown!.next, shown!.effect.print); onClose() })
  const select = (value: Choice, set: (v: Choice) => void, aria: string, none: string) => <select aria-label={aria} value={value} onChange={e => set(e.target.value as Choice)}>
    <option value="none">{none}</option><option value="keep">przy symbolu {symbol}</option><option value="part">drugi walor</option></select>

  return (<div className="split-editor" data-symbol={symbol}>
    <p><b>{symbol}</b>: jeden walor zostaje przy symbolu (z jego ceną i notowaniami), drugi dostaje osobne partie, cenę i historię. Pliki i operacje się nie zmieniają.</p>
    <div className="two">
      <label>Nazwa drugiego waloru<input value={name} onChange={e => changed(setName)(e.target.value)} /></label>
      <label>Symbol notowań (opcjonalnie)<input value={quote} onChange={e => changed(setQuote)(e.target.value)} /></label>
    </div>
    {isins.length > 0 && <fieldset><legend>Numery ISIN drugiego waloru</legend>
      {isins.map(i => <label key={i} className="row" style={{ justifyContent: 'flex-start' }}><input type="checkbox" checked={mine.includes(i)}
        onChange={e => changed(setMine)(e.target.checked ? [...mine, i].sort() : mine.filter(x => x !== i))} /> {i}</label>)}
      <div className="muted">Operacje i raporty z zaznaczonym numerem przypiszą się same, z pozostałymi zostaną przy symbolu.</div></fieldset>}
    {bare.length > 0 && <fieldset><legend>Dane bez ISIN – do którego waloru należą</legend>
      {bare.map(a => <div key={a} className="row"><span>{label(a)}</span>{select(accounts[a] ?? 'none', v => changed(setAccounts)({ ...accounts, [a]: v }), `Walor na rachunku ${label(a)}`, 'nie wiem – zostaw do przypisania')}</div>)}</fieldset>}
    {ops.length > 0 && <details><summary>Pojedyncze operacje ({ops.length}) – gdy na rachunku są oba walory</summary>
      {ops.map(t => { const k = opKey(t); return <div key={k} className="row"><span>{label(t.account)} · {opText(t)}{t.isin ? ` · ${t.isin}` : ''}</span>
        {select(picked[k] ?? 'none', v => changed(setPicked)({ ...picked, [k]: v }), `Walor operacji: ${label(t.account)} ${opText(t)}`, 'według ISIN i rachunku')}</div> })}</details>}
    {!name.trim() || !used ? <p className="muted">Podaj nazwę i wskaż, co należy do drugiego waloru: numer ISIN, rachunek albo operację.</p> : null}
    <p><button onClick={preview} disabled={busy || !name.trim() || !used}>Pokaż skutek</button>{' '}<button onClick={onClose}>Anuluj</button></p>
    {err && <p className="warn" role="alert">⚠ {err}</p>}
    {shown && <><Effect e={shown.effect} label={label} /><p><button className="primary" onClick={save} disabled={busy}>Zapisz rozdział</button></p></>}
  </div>)
}

function Undo({ symbol, label, onClose }: { symbol: string; label: (a: string) => string; onClose: () => void }) {
  const [effect, setEffect] = useState<SplitEffect | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<Choices>({})
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f() } catch (e) { setEffect(null); setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) } }
  return (<div className="split-editor" data-symbol={symbol}>
    <p>Cofnięcie rozdziału <b>{symbol}</b> łączy oba walory z powrotem pod jednym symbolem.</p>
    <p>{!effect && <><button onClick={() => run(async () => setEffect(await previewSymbolSplit(symbol, null, choices)))} disabled={busy}>Pokaż skutek cofnięcia</button>{' '}</>}<button onClick={onClose}>Anuluj</button></p>
    {err && <p className="warn" role="alert">⚠ {err}</p>}
    {effect && <><Effect e={effect} label={label} onChoice={(key, v) => { const next = { ...choices, [key]: v }; setChoices(next); void run(async () => setEffect(await previewSymbolSplit(symbol, null, next))) }} />
      <p><button className="primary" disabled={busy || effect.uncertain.some(u => !u.choice)} onClick={() => run(async () => { await saveSymbolSplit(symbol, null, effect.print, choices); onClose() })}>Potwierdź cofnięcie</button></p></>}
  </div>)
}

export function SymbolSplitCard({ m }: { m: Model }) {
  const data = useLive(load)
  const [open, setOpen] = useState<{ symbol: string; undo?: boolean } | null>(null)
  const [manual, setManual] = useState('')
  if (!data) return null
  const label = (a: string) => m.engine.label(a)
  const done = Object.keys(data.splits).sort()
  const found = [...m.conflicts.values()].filter(c => c.isins.length > 1 && !data.splits[c.symbol]).map(c => c.symbol).sort()
  const symbols = symbolsOf(data)
  if (!done.length && !symbols.length) return null
  const close = () => setOpen(null)
  const clash = collisions(data.tx, data.snapshots, new Set(data.accounts.filter(a => a.manual).map(a => a.key)), data.splits)
  return (
    <div className={`card small${m.splitPending.length ? ' warn' : ''}`} id="rozdzial-walorow"><h3>Dwa walory pod jednym symbolem</h3>
      {done.map(s => <div key={s} data-split={s}>
        <div className="row"><span><b>{s}</b>: rozdzielony · drugi walor: {data.splits[s]!.parts.map(p => p.name).join(', ')}</span>
          <span><button onClick={() => setOpen({ symbol: s })}>Popraw</button>{' '}<button onClick={() => setOpen({ symbol: s, undo: true })}>Cofnij rozdział</button></span></div>
        {costsToCheck(data.splits[s]!, data.snapshots, data.costs, data.dates).length > 0 && <div className="warn" data-costs-check={s}>
          <p>⚠ {costsToCheck(data.splits[s]!, data.snapshots, data.costs, data.dates).map(label).join(', ')}: koszt albo datę przy symbolu {s} mogła wpisać jeszcze całość pozycji, przed rozdziałem. Sprawdź je w Portfelu.</p>
          <button onClick={() => confirmCosts(s)}>Sprawdziłem, dotyczą tylko {s}</button></div>}
        {clash.filter(c => c.symbol === s).map(c => <p key={c.id} className="warn">⚠ {collisionText(c)}</p>)}
        {m.splitPending.filter(u => u.symbol === s).map(u => <p key={u.account}>⚠ {label(u.account)}: do przypisania {u.ops.length} operacji i {u.positions} pozycji z raportu. Do tego czasu wynik jest niepewny.</p>)}
      </div>)}
      {found.map(s => <div key={s} className="row"><span><b>{symLabel(fileSymbol(s))}</b>: dwa numery ISIN</span><button onClick={() => setOpen({ symbol: s })}>Rozdziel</button></div>)}
      {symbols.length > 0 && <details><summary>Rozdziel ręcznie wybrany symbol</summary>
        <p className="muted">Gdy dwa różne papiery mają ten sam skrót, a pliki nie podają ISIN (np. XTB).</p>
        <div className="row" style={{ justifyContent: 'flex-start' }}><select aria-label="Który walor rozdzielić" value={manual} onChange={e => setManual(e.target.value)}><option value="">wybierz symbol</option>{symbols.map(s => <option key={s}>{s}</option>)}</select>
          <button disabled={!manual} onClick={() => setOpen({ symbol: manual })}>Rozdziel ten symbol</button></div></details>}
      {open && (open.undo ? <Undo key={`u${open.symbol}`} symbol={open.symbol} label={label} onClose={close} />
        : <Editor key={open.symbol} d={data} symbol={open.symbol} label={label} onClose={close} />)}
    </div>
  )
}

/** Sprawa w „Do zrobienia”: po rozdziale pojawiły się dane, których żadna reguła nie obejmuje. */
export function SplitPending({ m }: { m: Model }) {
  if (!m.splitPending.length) return null
  return (<div className="card warn small" id="do-przypisania"><h3>Walor do przypisania ({m.splitPending.length})</h3>
    {m.splitPending.map(u => <p key={`${u.symbol}${u.account}`}><b>{u.symbol}</b> · {m.engine.label(u.account)}: nowe dane bez ISIN. Wynik tej pozycji jest niepewny. Przypisz je w Więcej → Ceny, „Dwa walory pod jednym symbolem”.</p>)}
  </div>)
}
