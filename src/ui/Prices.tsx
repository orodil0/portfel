import { symLabel } from '../core/assetId'
import { saveReportCost } from '../costBasis'
import { useSort } from './sort'
/** Ceny do uzupełnienia na miejscu: pozycje bez ceny (od razu z polem do wpisania) i pełna lista cen do edycji. */
import { useState } from 'react'
import type { StaleRate } from '../core/fx'
import { db, setMetaEntry } from '../db'
import { costKey } from '../core/reports'
import type { Holding } from '../core/tax'
import type { Price } from '../core/types'
import { canPin, type AccountPrices, type SymbolConflict, type SuspectPrice } from '../core/identity'
import { date, n2, qty, zl } from '../fmt'
import { IsinSplitPreview } from './IsinSplit'

export const PRICE_CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']
const num = (v: string) => { const x = +v.replace(',', '.').replace(/\s/g, ''); return v.trim() === '' || !isFinite(x) ? null : x }

export async function saveManualPrice(symbol: string, price: number, currency: string) {
  await db.prices.put({ symbol: symbol.trim(), price, currency, asOf: new Date().toISOString(), source: 'ręcznie' })
}

/** Waluta notowania z końcówki symbolu brokera (XTB: .US, .DE…), gdy nie znamy ceny. */
export function guessCurrency(symbol: string): string {
  const sfx = symbol.toUpperCase().split('.').at(-1)
  return ({ US: 'USD', DE: 'EUR', NL: 'EUR', FR: 'EUR', IT: 'EUR', ES: 'EUR', BE: 'EUR', PT: 'EUR', FI: 'EUR', IE: 'EUR', AT: 'EUR', UK: 'GBP', CH: 'CHF' } as Record<string, string>)[sfx ?? ''] ?? 'PLN'
}
interface Missing { symbol: string; name?: string; accounts: string[]; quantity: number; currency: string }
/** Pozycje bez ceny, zgrupowane po symbolu (jedna cena dla wszystkich rachunków). */
export function missingOf(holdings: Holding[]): Missing[] {
  const by = new Map<string, Missing>()
  for (const h of holdings) {
    if (h.value !== null || h.ambiguous) continue // symbol w konflikcie (#68) ma osobną tabelę – wspólna cena nic by nie dała
    const m = by.get(h.symbol) ?? { symbol: h.symbol, name: h.name, accounts: [], quantity: 0, currency: h.priceCurrency ?? guessCurrency(h.symbol) }
    m.quantity += h.quantity
    if (!m.accounts.includes(h.label)) m.accounts.push(h.label)
    by.set(h.symbol, m)
  }
  return [...by.values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
}

/** Tabela brakujących cen z polami do wpisania. Po zapisie pozycja znika z tabeli i wchodzi do wyceny. */
export function MissingPrices({ holdings, title = 'Brakujące ceny' }: { holdings: Holding[]; title?: string }) {
  const rows = missingOf(holdings)
  const [val, setVal] = useState<Record<string, string>>({})
  const [cur, setCur] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  if (!rows.length) return null
  const save = async (r: Missing) => {
    const p = num(val[r.symbol] ?? '')
    if (p === null || p <= 0) { setErr(`${symLabel(r.symbol)}: wpisz cenę większą od zera.`); return }
    setErr(null)
    await saveManualPrice(r.symbol, p, cur[r.symbol] ?? r.currency)
  }
  const saveAll = async () => { for (const r of rows) if (num(val[r.symbol] ?? '') !== null) await save(r) }
  const filled = rows.filter(r => num(val[r.symbol] ?? '') !== null).length
  return (
    <div className="card warn" id="brakujace-ceny"><h3>{title} ({rows.length})</h3>
      <p className="small">Bez ceny wartość tych pozycji nie wchodzi do sumy portfela ani wyniku. Wpisz cenę za jednostkę – zapisze się jako cena ręczna z dzisiejszą datą (nowsze notowanie z pliku ją zastąpi).</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Symbol</th><th className="l">Nazwa</th><th className="l">Rachunek</th><th>Jednostki</th><th>Cena</th><th>Waluta</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.symbol}>
          <td className="l"><b>{symLabel(r.symbol)}</b></td>
          <td className="l">{r.name ?? ''}</td>
          <td className="l">{r.accounts.join(', ')}</td>
          <td className="r">{qty(r.quantity)}</td>
          <td><input type="text" inputMode="decimal" aria-label={`Cena ${symLabel(r.symbol)}`} placeholder="cena" value={val[r.symbol] ?? ''}
            onChange={e => setVal({ ...val, [r.symbol]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') save(r) }} style={{ width: 90 }} /></td>
          <td><select aria-label={`Waluta ${symLabel(r.symbol)}`} value={cur[r.symbol] ?? r.currency} onChange={e => setCur({ ...cur, [r.symbol]: e.target.value })}>
            {[...new Set([r.currency, ...PRICE_CURRENCIES])].map(c => <option key={c}>{c}</option>)}</select></td>
          <td><button onClick={() => save(r)}>Zapisz</button></td>
        </tr>)}
      </tbody></table></div>
      {err && <p className="small">⚠ {err}</p>}
      {filled > 1 && <button className="primary" onClick={saveAll}>Zapisz wszystkie wpisane ({filled})</button>}
    </div>
  )
}

export async function saveAccountPrice(account: string, symbol: string, p: { price: number; currency: string } | null) {
  const entry: AccountPrices[string] | undefined = p === null ? undefined : { ...p, asOf: new Date().toISOString() }
  await setMetaEntry('accountPrices', costKey(account, symbol), entry)
}

/** #68: symbol oznacza różne instrumenty – wspólna cena wstrzymana; cenę podaje się osobno dla rachunku. */
export function AmbiguousPrices({ holdings, conflicts, pinned }: { holdings: Holding[]; conflicts: Map<string, SymbolConflict>; pinned: AccountPrices }) {
  const rows = holdings.filter(h => h.ambiguous && conflicts.has(h.symbol)) // pozycja czekająca na przypisanie po rozdziale nie ma konfliktu ceny
  const [val, setVal] = useState<Record<string, string>>({})
  const [cur, setCur] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const split = [...conflicts.values()].some(c => c.isins.length > 1)
  // podgląd rozdziału (#68 B) jest potrzebny także po sprzedaży pozycji – dotyczy kosztu sprzedaży
  if (!rows.length) return split ? <IsinSplitPreview /> : null
  const k = (h: Holding) => costKey(h.account, h.symbol)
  const save = async (h: Holding) => {
    const p = num(val[k(h)] ?? '')
    if (p === null || p <= 0) { setErr(`${symLabel(h.symbol)} (${h.label}): wpisz cenę większą od zera.`); return }
    setErr(null)
    await saveAccountPrice(h.account, h.symbol, { price: p, currency: cur[k(h)] ?? h.priceCurrency ?? guessCurrency(h.symbol) })
    setVal({ ...val, [k(h)]: '' })
  }
  const why = (c: SymbolConflict) => c.isins.length > 1 ? `różne ISIN: ${c.isins.join(', ')}` : `różne waluty ceny w raportach: ${c.currencies.join(', ')}`
  return (<>
    <div className="card warn" id="niejednoznaczne-ceny"><h3>Cena niejednoznaczna ({rows.length})</h3>
      <p className="small">Pod tym samym symbolem są dane dwóch różnych instrumentów, a tabela cen ma jedną cenę na symbol. Żeby jedna pozycja nie dostała ceny drugiej, wspólna cena i notowania są dla tych symboli wstrzymane. Wpisz cenę osobno dla rachunku – pozycja z raportu bez wpisanej ceny zostaje przy wycenie z raportu.</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Symbol</th><th className="l">Rachunek</th><th className="l">Powód</th><th>Jednostki</th><th>Cena rachunku</th><th>Nowa cena</th><th>Waluta</th><th></th></tr></thead><tbody>
        {rows.map(h => { const c = conflicts.get(h.symbol)!, pin = pinned[k(h)], ok = canPin(c, h.account), ccy = h.priceCurrency ?? guessCurrency(h.symbol); return (<tr key={k(h)}>
          <td className="l"><b>{symLabel(h.symbol)}</b>{h.name && h.name !== h.symbol && <div className="muted">{h.name}</div>}</td>
          <td className="l">{h.label}</td>
          <td className="l">{why(c)}{!ok && <div>Na tym rachunku pod jednym symbolem są dwa instrumenty – niepewne jest też rozliczenie partii (koszt, wynik, podatek). Popraw symbol w operacjach jednego z nich.</div>}</td>
          <td className="r">{qty(h.quantity)}</td>
          <td className="r">{pin && ok ? <>{n2(pin.price)} {pin.currency}<div className="muted">{date(pin.asOf)}</div></> : h.value === null ? 'brak' : 'z raportu'}</td>
          <td>{ok && <input type="text" inputMode="decimal" aria-label={`Cena ${symLabel(h.symbol)} na rachunku ${h.label}`} placeholder="cena" value={val[k(h)] ?? ''}
            onChange={e => setVal({ ...val, [k(h)]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') save(h) }} style={{ width: 90 }} />}</td>
          <td>{ok && <select aria-label={`Waluta ${symLabel(h.symbol)} na rachunku ${h.label}`} value={cur[k(h)] ?? ccy} onChange={e => setCur({ ...cur, [k(h)]: e.target.value })}>
            {[...new Set([ccy, ...PRICE_CURRENCIES])].map(x => <option key={x}>{x}</option>)}</select>}</td>
          <td>{ok && <><button onClick={() => save(h)}>Zapisz</button>{pin && <> <button onClick={() => saveAccountPrice(h.account, h.symbol, null)}>Usuń</button></>}</>}</td>
        </tr>) })}
      </tbody></table></div>
      {err && <p className="small">⚠ {err}</p>}
    </div>
    {split && <IsinSplitPreview />}
  </>)
}

/** #106: cena, która wygląda na kwotę aktywa z innego rachunku – użytkownik potwierdza ją albo poprawia; nic nie znika samo. */
export function SuspectPrices({ rows, label }: { rows: SuspectPrice[]; label: (account: string) => string }) {
  const [val, setVal] = useState<Record<string, string>>({})
  if (!rows.length) return null
  const save = async (r: SuspectPrice, v: number | null) => { if (v !== null && v > 0) { await saveManualPrice(r.symbol, v, r.currency); setVal({ ...val, [r.symbol]: '' }) } }
  return (
    <div className="card warn" id="ceny-do-sprawdzenia"><h3>Cena do sprawdzenia ({rows.length})</h3>
      <p className="small">Ta cena ma ten sam symbol, dzień, kwotę i walutę co aktywo wyceniane kwotą (lokata, nieruchomość) na innym rachunku, a dziś wycenia papier liczony w sztukach. To możliwe źródło, nie pewność: starsza wersja aplikacji zapisywała kwotę aktywa jako cenę. Jeśli to kwota całego aktywa, a nie cena jednej sztuki, wartość portfela jest zawyżona. Wpisz właściwą cenę jednej sztuki albo potwierdź obecną.</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Symbol</th><th className="l">Możliwe źródło</th><th className="l">Wycenia papier na</th><th>Obecna cena</th><th>Właściwa cena</th><th></th></tr></thead><tbody>
        {rows.map(r => <tr key={r.symbol}>
          <td className="l"><b>{symLabel(r.symbol)}</b></td><td className="l">{label(r.from)}<div className="muted">{date(r.asOf)} · {n2(r.price)} {r.currency}</div></td><td className="l">{r.used.map(label).join(', ')}</td>
          <td className="r">{n2(r.price)} {r.currency}</td>
          <td><input type="text" inputMode="decimal" aria-label={`Właściwa cena ${symLabel(r.symbol)}`} placeholder="cena 1 szt." value={val[r.symbol] ?? ''} onChange={e => setVal({ ...val, [r.symbol]: e.target.value })} style={{ width: 100 }} /></td>
          <td><button onClick={() => save(r, num(val[r.symbol] ?? ''))}>Zapisz</button> <button onClick={() => save(r, r.price)}>Cena jest poprawna</button></td>
        </tr>)}
      </tbody></table></div>
    </div>
  )
}

/** Adnotacja o kursach zastępczych: brakowało kursu NBP z danego dnia, więc tymczasowo użyto kursu z innego dnia. */
export function StaleRates({ rows }: { rows: StaleRate[] }) {
  if (!rows.length) return null
  return (
    <div className="card warn small" id="kursy-nieaktualne"><b>Kurs nieaktualny</b>
      {rows.map(r => <div key={r.ccy}>⚠ {r.ccy}: brak kursu NBP {r.days === 1 ? `z dnia ${date(r.first)}` : `dla ${r.days} dni (${date(r.first)} – ${date(r.last)})`}; tymczasowo użyto kursu z {r.from.length === 1 ? date(r.from[0]) : `${date(r.from[0])} – ${date(r.from.at(-1)!)}`}.</div>)}
      <div className="muted">Kwoty w zł przeliczone tym kursem, także wynik i podatek, są przybliżone. Właściwy kurs zostanie pobrany przy następnym połączeniu z NBP i adnotacja zniknie.</div>
    </div>
  )
}

/** Wszystkie ceny z możliwością poprawy w wierszu i dodania nowej. */
export function PriceList({ prices }: { prices: Price[] }) {
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [ns, setNs] = useState(''), [np, setNp] = useState(''), [nc, setNc] = useState('PLN')
  const [q, setQ] = useState('')
  const shown = prices.filter(p => !q || p.symbol.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.symbol.localeCompare(b.symbol))
  const srt = useSort(shown, { symbol: p => symLabel(p.symbol), cena: p => p.price, waluta: p => p.currency, dzien: p => p.asOf, zrodlo: p => p.source })
  const save = async (p: Price) => { const v = num(edit[p.symbol] ?? ''); if (v !== null && v > 0) { await saveManualPrice(p.symbol, v, p.currency); setEdit({ ...edit, [p.symbol]: '' }) } }
  const add = async () => { const v = num(np); if (ns.trim() && v !== null && v > 0) { await saveManualPrice(ns, v, nc); setNs(''); setNp('') } }
  return (
    <>
      <div className="three"><label>Symbol<input value={ns} onChange={e => setNs(e.target.value)} /></label>
        <label>Cena<input type="text" inputMode="decimal" value={np} onChange={e => setNp(e.target.value)} /></label>
        <label>Waluta<select value={nc} onChange={e => setNc(e.target.value)}>{PRICE_CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label></div>
      <button onClick={add}>Dodaj / ustaw cenę</button>
      <details className="small"><summary>Wszystkie ceny ({prices.length}) – popraw w wierszu</summary>
        <input placeholder="szukaj symbolu" value={q} onChange={e => setQ(e.target.value)} />
        <div className="scroll"><table className="t small"><thead><tr>{srt.th('symbol', 'Symbol', 'l')}{srt.th('cena', 'Cena')}{srt.th('waluta', 'Waluta')}{srt.th('dzien', 'Z dnia')}{srt.th('zrodlo', 'Źródło', 'l')}<th>Nowa cena</th><th></th></tr></thead><tbody>
          {srt.rows.map(p => <tr key={p.symbol}>
            <td className="l">{symLabel(p.symbol)}</td><td className="r">{n2(p.price)}</td><td>{p.currency}</td><td>{date(p.asOf)}</td><td className="l">{p.source}</td>
            <td><input type="text" inputMode="decimal" aria-label={`Nowa cena ${symLabel(p.symbol)}`} value={edit[p.symbol] ?? ''} onChange={e => setEdit({ ...edit, [p.symbol]: e.target.value })}
              onKeyDown={e => { if (e.key === 'Enter') save(p) }} style={{ width: 90 }} /></td>
            <td><button onClick={() => save(p)}>Zapisz</button></td></tr>)}
        </tbody></table></div>
      </details>
    </>
  )
}

export { saveReportCost }

/** Pozycje z raportu bez kosztu zakupu: pole na koszt łączny albo średnią cenę. Wpisane koszty można usunąć. */
export function MissingCosts({ holdings }: { holdings: Holding[] }) {
  const rows = holdings.filter(h => h.fromReport && h.value !== null && h.gain === null)
  const manual = holdings.filter(h => h.costManual)
  const [val, setVal] = useState<Record<string, string>>({})
  const [mode, setMode] = useState<Record<string, 'total' | 'unit'>>({})
  const [err, setErr] = useState<string | null>(null)
  const unchecked = holdings.filter(h => h.costUnchecked)
  if (!rows.length && !manual.length && !unchecked.length) return null
  const k = (h: Holding) => costKey(h.account, h.symbol)
  const save = async (h: Holding) => {
    const v = num(val[k(h)] ?? '')
    if (v === null || v < 0) { setErr(`${symLabel(h.symbol)}: wpisz koszt (0 lub więcej).`); return }
    setErr(null)
    await saveReportCost(h.account, h.symbol, (mode[k(h)] ?? 'total') === 'unit' ? v * h.quantity : v)
  }
  const taxable = rows.some(h => h.wrapper === 'Zwykły')
  return (
    <div className="card warn" id="brakujacy-koszt"><h3>{!rows.length && unchecked.length ? `Koszty do sprawdzenia (${unchecked.length})` : `Brak kosztu zakupu (${rows.length})`}</h3>
      {rows.length > 0 && <>
        <p className="small">Te pozycje znamy tylko z raportu brokera – jest ilość i wycena, ale nie cena zakupu, więc nie da się policzyć zysku. Wpisz koszt łączny (z prowizjami) albo średnią cenę za sztukę w zł. Gdy kupowałeś po różnych cenach, średnia ważona = łączny koszt ÷ liczba sztuk.</p>
        {taxable && <p className="small">Na rachunku zwykłym do podatku lepiej dodać same zakupy (Transakcje › Dodaj) – z datą i ceną każdego zakupu. Koszt wpisany tutaj służy tylko do pokazania zysku.</p>}
        <div className="scroll"><table className="t small"><thead><tr><th className="l">Symbol</th><th className="l">Rachunek</th><th>Jednostki</th><th>Wycena</th><th>Koszt w zł</th><th></th><th></th></tr></thead><tbody>
          {rows.map(h => <tr key={k(h)}>
            <td className="l"><b>{symLabel(h.symbol)}</b>{h.name && h.name !== h.symbol && <div className="muted">{h.name}</div>}</td>
            <td className="l">{h.label} · {h.wrapper}</td>
            <td className="r">{qty(h.quantity)}</td>
            <td className="r">{zl(h.value)}</td>
            <td><input type="text" inputMode="decimal" aria-label={`Koszt ${symLabel(h.symbol)}`} placeholder="koszt" value={val[k(h)] ?? ''}
              onChange={e => setVal({ ...val, [k(h)]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') save(h) }} style={{ width: 90 }} /></td>
            <td><select aria-label={`Rodzaj kosztu ${symLabel(h.symbol)}`} value={mode[k(h)] ?? 'total'} onChange={e => setMode({ ...mode, [k(h)]: e.target.value as 'total' | 'unit' })}>
              <option value="total">łącznie</option><option value="unit">za sztukę</option></select></td>
            <td><button onClick={() => save(h)}>Zapisz</button></td>
          </tr>)}
        </tbody></table></div>
        {rows.filter(h => h.costStale !== undefined).map(h => <p key={k(h)} className="small" data-cost-stale={h.symbol}>⚠ <b>{symLabel(h.symbol)}</b> · {h.label}: raport pokazuje inny skład niż przy wpisaniu kosztu, więc poprzednia kwota {zl(h.costStale!)} nie jest liczona. Potwierdź ją albo wpisz nową.{' '}
          <button onClick={() => saveReportCost(h.account, h.symbol, h.costStale!)}>Nadal {zl(h.costStale!)} – potwierdzam</button></p>)}
        {err && <p className="small">⚠ {err}</p>}
      </>}
      {unchecked.length > 0 && <div id="niesprawdzone-koszty">
        {unchecked.some(h => !h.costDoubt) && <p className="small">Kwoty wpisane ręcznie zanim aplikacja zaczęła pilnować, ilu sztuk dotyczą. Zysk jest z nich liczony jak dotąd. Sprawdź, czy każda to koszt wszystkich obecnych sztuk, i potwierdź ją albo wpisz nową.</p>}
        {unchecked.some(h => h.costClash) && <p className="small">Dwa raporty z tej samej chwili podają różne koszty. Pokazany jest koszt z później wczytanego. Potwierdź kwotę albo wpisz właściwą.</p>}
        {unchecked.some(h => h.costDoubt && !h.costClash) && <p className="small">Koszty przejęte z innego raportu, których nie da się potwierdzić numerem ISIN, więc mogą dotyczyć innego papieru. Potwierdź kwotę albo wpisz właściwą.</p>}
        {unchecked.map(h => <div key={k(h)} className="row small" data-cost-unchecked={h.symbol}><span><b>{symLabel(h.symbol)}</b> · {h.label}: {zl(h.cost)} za {qty(h.quantity)} szt.{h.costClash ? ' (raporty podają różne kwoty)' : h.costDoubt && ' (przejęty z innego raportu)'}</span>
          <span><button onClick={() => saveReportCost(h.account, h.symbol, h.cost)}>Potwierdź</button>{' '}
            <input type="text" inputMode="decimal" aria-label={`Nowy koszt ${symLabel(h.symbol)}`} placeholder="nowa kwota" value={val[k(h)] ?? ''}
              onChange={e => setVal({ ...val, [k(h)]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') save(h) }} style={{ width: 110 }} />{' '}
            <button onClick={() => save(h)}>Zapisz nową</button></span></div>)}
        {!rows.length && err && <p className="small">⚠ {err}</p>}
      </div>}
      {manual.length > 0 && <details className="small"><summary>Koszty wpisane ręcznie ({manual.length})</summary>
        {manual.map(h => <div key={k(h)} className="row"><span>{symLabel(h.symbol)} · {h.label}: {zl(h.cost)}</span><button onClick={() => saveReportCost(h.account, h.symbol, null)}>Usuń</button></div>)}
      </details>}
    </div>
  )
}
