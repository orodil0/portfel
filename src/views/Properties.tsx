/** Majątek poza rachunkami – etap M3: nieruchomości (własne i pod wynajem) z wyceną według średnich cen NBP i najmem. */
import { useState } from 'react'
import { localDay } from '../core/day'
import { date, pct, zl } from '../fmt'
import { NBP_CITIES, OTHER_CITY, propertiesSummary, quarterPl, rentCountedFrom, type PriceIndex, type Property, type PropertyRow } from '../core/property'
import { loansSummary } from '../core/loans'
import type { WealthItem } from '../core/wealth'
import { addProperty, changeProperty, deleteProperty, moveAssetToProperty } from '../wealth'
import { movableAssets, valuationFromAsset, type MovableAsset } from '../core/assetMove'
import { db } from '../db'
import { useLive } from '../model'
import type { Rates } from '../ui/wealthRates'
import { usePriceIndex } from '../ui/propertyIndex'
import { Events } from './Loans'

const today = () => localDay()
const num = (v: string): number | undefined => { const t = v.trim().replace(/\s/g, '').replace(',', '.'); if (!t) return undefined; const n = Number(t); return Number.isFinite(n) ? n : NaN }
const without = <T,>(xs: T[], key: keyof T, v: string) => xs.filter(x => x[key] !== v)

interface Fields { home: boolean; name: string; city: string; area: string; price: string; bought: string; costs: string; share: string; tax: 'ryczałt' | 'stawka'; rate: string }

/** Aktywo z rachunku inwestycyjnego z nazwą rachunku – do przeniesienia formularzem nieruchomości. */
type FromAsset = MovableAsset & { label: string }
const plain = (v: number) => String(v).replace('.', ',')

/** Podgląd skutku przeniesienia – pokazywany przed zapisem; liczy się z bieżących pól formularza. */
function MovePreview({ a, bought, share }: { a: FromAsset; bought: string; share: number | undefined }) {
  const ok = share !== undefined && share > 0 && share <= 100
  const val = ok && bought ? valuationFromAsset(a, { bought, share: share! }) : []
  return (
    <div className="held small" data-move-preview>
      <p><b>Co się zmieni po zapisie</b> (do tego czasu nic nie jest zmieniane):</p>
      <ul>
        <li>Z rachunku „{a.label}” zniknie pozycja „{a.name}”{a.value === null ? ' (bez wyceny)' : <> o kwocie <b className="num">{zl(a.value)}</b> (stan na {date(a.asOf)})</>}.
          {a.value !== null && <> Wartość portfela inwestycji spadnie o tę kwotę.</>} Wynik inwestycji przestanie obejmować tę pozycję
          {a.value !== null && a.cost !== null ? <> (dziś: <span className="num">{zl(a.value - a.cost)}</span> ponad koszt)</> : ' (koszt pozycji nie był wpisany)'}.</li>
        <li>W nieruchomościach powstanie nowy wpis. {val.length ? <>Kwota z rachunku zostanie zapisana jako wycena ręczna na {date(val[0].date)}{share! < 100 ? <> – dla całej nieruchomości <span className="num">{zl(val[0].amount)}</span> przy udziale {plain(share!)}%</> : null}, więc łączny majątek się nie zmieni.</>
          : a.value === null ? 'Pozycja nie ma wyceny, więc nieruchomość zostanie wyceniona według cen NBP albo w cenie zakupu.'
          : bought && a.asOf < bought ? 'Stan rachunku jest sprzed dnia zakupu, więc jego kwota nie zostanie przeniesiona jako wycena – nieruchomość zostanie wyceniona według cen NBP albo w cenie zakupu.'
          : 'Kwota z rachunku zostanie zapisana jako wycena ręczna – podaj dzień zakupu i udział, żeby zobaczyć szczegóły.'}</li>
        <li>Cofnięcie: w „Ręcznym stanie rachunku” wybierz „Przywróć poprzedni”, a potem usuń nieruchomość. Dotychczasowy stan rachunku zastąpi zapisany wcześniej stan poprzedni.</li>
      </ul>
    </div>)
}

function PropertyForm({ edit, from, cities, onDone }: { edit?: Property; from?: FromAsset; cities: string[]; onDone: () => void }) {
  const [f, setF] = useState<Fields>(() => edit
    ? { home: !!edit.home, name: edit.name, city: edit.city, area: edit.area === undefined ? '' : String(edit.area), price: String(edit.price), bought: edit.bought, costs: String(edit.costs), share: String(edit.share),
        tax: edit.rentTax.mode, rate: edit.rentTax.mode === 'stawka' ? String(edit.rentTax.rate) : '' }
    : { home: false, name: from?.name ?? '', city: cities[0], area: '', price: from ? plain(from.cost ?? from.value ?? 0).replace(/^0$/, '') : '', bought: from?.bought ?? '', costs: '', share: '100', tax: 'ryczałt', rate: '' })
  const [err, setErr] = useState<string | null>(null)
  const set = (p: Partial<Fields>) => setF({ ...f, ...p })
  const save = async () => {
    try {
      const price = num(f.price), costs = num(f.costs) ?? 0, share = num(f.share), area = num(f.area), rate = num(f.rate)
      if (!f.name.trim()) throw new Error('Podaj nazwę.')
      if (price === undefined || !(price > 0)) throw new Error('Podaj cenę zakupu większą od zera.')
      if (!f.bought || f.bought > today()) throw new Error('Podaj dzień zakupu, nie późniejszy niż dzisiaj.')
      if (!(costs >= 0)) throw new Error('Koszty zakupu nie mogą być ujemne.')
      if (share === undefined || !(share > 0 && share <= 100)) throw new Error('Udział podaj w procentach, od 1 do 100.')
      if (area !== undefined && !(area > 0)) throw new Error('Powierzchnia musi być większa od zera.')
      if (!f.home && f.tax === 'stawka' && (rate === undefined || !(rate >= 0 && rate <= 100))) throw new Error('Podaj stawkę podatku od najmu w procentach.')
      const d = { home: f.home, name: f.name, city: f.city, area, price, bought: f.bought, costs, share, rentTax: f.home ? edit?.rentTax ?? { mode: 'ryczałt' as const } : f.tax === 'ryczałt' ? { mode: 'ryczałt' as const } : { mode: 'stawka' as const, rate: rate! } }
      if (edit) await changeProperty(edit.id, p => ({ ...p, ...d }))
      else if (from) await moveAssetToProperty(from.account, from.symbol, from.value, d)
      else await addProperty(d)
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="form" data-property-form>
      <div className="three">
        <label>Przeznaczenie<select value={f.home ? 'home' : 'rent'} onChange={e => set({ home: e.target.value === 'home' })}><option value="rent">wynajmuję</option><option value="home">mieszkam (bez najmu)</option></select></label>
      </div>
      <div className="three">
        <label>Nazwa<input value={f.name} onChange={e => set({ name: e.target.value })} placeholder={f.home ? 'np. Mój dom' : 'np. Mieszkanie na wynajem'} /></label>
        <label>Miasto<select value={f.city} onChange={e => set({ city: e.target.value })}>{cities.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Powierzchnia, m² (opcjonalnie)<input inputMode="decimal" value={f.area} onChange={e => set({ area: e.target.value })} /></label>
      </div>
      <div className="three">
        <label>Cena zakupu, zł<input inputMode="decimal" value={f.price} onChange={e => set({ price: e.target.value })} placeholder="0,00" /></label>
        <label>Dzień zakupu<input type="date" max={today()} value={f.bought} onChange={e => set({ bought: e.target.value })} /></label>
        <label>Koszty zakupu, zł<input inputMode="decimal" value={f.costs} onChange={e => set({ costs: e.target.value })} placeholder="PCC, notariusz, prowizja, remont" /></label>
      </div>
      <div className="three">
        <label>Twój udział, %<input inputMode="decimal" value={f.share} onChange={e => set({ share: e.target.value })} /></label>
        {!f.home && <label>Podatek od najmu<select value={f.tax} onChange={e => set({ tax: e.target.value as Fields['tax'] })}><option value="ryczałt">ryczałt (najem prywatny)</option><option value="stawka">własna stawka od dochodu (działalność)</option></select></label>}
        {!f.home && f.tax === 'stawka' && <label>Stawka, %<input inputMode="decimal" value={f.rate} onChange={e => set({ rate: e.target.value })} /></label>}
      </div>
      <p className="small muted">Kwoty wpisz dla całej nieruchomości – przy współwłasności aplikacja policzy Twoją część z udziału. Miasto spoza listy NBP wybierz jako „{OTHER_CITY}”: wycena pójdzie za średnią z siedmiu największych miast.</p>
      {err && <p className="small" role="alert">⚠ {err}</p>}
      {from && <MovePreview a={from} bought={f.bought} share={num(f.share)} />}
      <button className="primary" onClick={save}>{edit ? 'Zapisz zmiany' : from ? 'Przenieś do nieruchomości' : 'Zapisz nieruchomość'}</button>{' '}<button onClick={onDone}>{from ? 'Zrezygnuj' : 'Anuluj'}</button>
    </div>)
}

/** Historia najmu: miesięczny przychód i koszty obowiązujące od dnia. */
function RentForm({ p }: { p: Property }) {
  const [day, setDay] = useState(today()), [income, setIncome] = useState(''), [costs, setCosts] = useState(''), [err, setErr] = useState<string | null>(null)
  const rows = [...p.rent].sort((a, b) => b.from.localeCompare(a.from))
  const add = async () => {
    try {
      const i = num(income), c = num(costs) ?? 0
      if (i === undefined || !(i >= 0) || !(c >= 0)) throw new Error('Podaj miesięczny przychód (0 = pustostan) i koszty, nieujemne.')
      if (!day) throw new Error('Podaj dzień.')
      await changeProperty(p.id, x => ({ ...x, rent: [...without(x.rent, 'from', day), { from: day, income: i, costs: c }] }))
      setIncome(''); setCosts(''); setErr(null)
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <details data-events="Najem"><summary>Najem ({rows.length})</summary>
      <p className="muted">Miesięczny przychód i koszty właściciela (czynsz administracyjny, media, ubezpieczenie) od podanego dnia. Zmianę czynszu albo pustostan (przychód 0) dopisz jako nowy wpis. Miesiąc liczy się po jego 15. dniu.</p>
      {rows.length > 0 && <table className="t small"><tbody>{rows.map(r => <tr key={r.from}><td className="l">od {date(r.from)}</td><td className="r num">{zl(r.income)} przychodu · {zl(r.costs)} kosztów</td>
        <td className="r"><button aria-label={`Usuń wpis najmu od ${date(r.from)}`} onClick={() => changeProperty(p.id, x => ({ ...x, rent: without(x.rent, 'from', r.from) })).catch(e => setErr(e.message))}>Usuń</button></td></tr>)}</tbody></table>}
      <div className="three">
        <label>Od dnia<input type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        <label>Przychód miesięczny, zł<input inputMode="decimal" value={income} onChange={e => setIncome(e.target.value)} /></label>
        <label>Koszty miesięczne, zł<input inputMode="decimal" value={costs} onChange={e => setCosts(e.target.value)} /></label>
      </div>
      {err && <p role="alert">⚠ {err}</p>}
      <button onClick={add}>Dodaj</button>
    </details>)
}

function how(r: PropertyRow): string {
  const v = r.valuation
  if (v.method === 'ręczna') return `wycena ręczna z ${date(v.asOf)}`
  if (v.method === 'indeks') return `szacunek według średnich NBP za ${quarterPl(v.quarter!)}${v.basis === 'średnia 7 miast' ? ' (średnia 7 miast)' : ''}, względem ${quarterPl(v.baseQuarter!)}`
  return `cena zakupu – ${v.note}`
}

/** Sprzeczne daty (#216): najem albo wycena sprzed dnia zakupu. Zapis jest dozwolony (lokal kupiony z najemcą), obliczenia zaczynają się od zakupu. */
function conflict(p: Property): string[] {
  const out: string[] = [], from = rentCountedFrom(p)
  if (from) {
    const first = [...p.rent].sort((a, b) => a.from.localeCompare(b.from))[0].from
    out.push(`Najem jest wpisany od ${date(first)}, a zakup ma datę ${date(p.bought)}. Najem liczę od ${from.slice(5)}.${from.slice(0, 4)} – miesiące sprzed zakupu nie wchodzą do przychodu, podatku ani wyniku. Jeśli to pomyłka, popraw dzień zakupu (Edytuj) albo wpis najmu.`)
  }
  const early = p.valuations.filter(v => v.date < p.bought).length
  if (early) out.push(`Wycena ręczna sprzed dnia zakupu (${early}) jest pomijana. Popraw jej datę albo dzień zakupu.`)
  const last = [...p.rent].sort((a, b) => b.from.localeCompare(a.from))[0]
  if (p.home && last && (last.income > 0 || last.costs > 0)) out.push('Zaznaczone „mieszkam”, a najem z historii nadal się nalicza. W „Szczegóły i zmiany → Najem” dodaj wpis z przychodem 0 i kosztami 0 od dnia, w którym najem się skończył.')
  return out
}

function PropertyLine({ r, day, cities }: { r: PropertyRow; day: string; cities: string[] }) {
  const p = r.item, y = r.rentYear
  const [open, setOpen] = useState<'details' | 'edit' | null>(null)
  return (
    <div className="row" data-property={p.name}>
      <div className="grow">
        <b>{p.name}</b> <span className="small muted">{[p.home ? 'mieszkam' : null, p.city, p.area ? `${String(p.area).replace('.', ',')} m²` : null, p.share < 100 ? `udział ${String(p.share).replace('.', ',')}%` : null].filter(Boolean).join(' · ')}</span>
        <div className="small muted" data-how>{how(r)}</div>
        <div className="small">{p.home && !p.rent.length ? 'zmiana wartości ponad koszt' : 'wynik'}: <b className={'num ' + (r.result >= 0 ? 'pos' : 'neg')}>{zl(r.result)}</b>{r.xirr !== null && <> · {pct(r.xirr * 100)} rocznie</>}
          {r.ltv !== null && <> · kredyt {zl(r.debt)}, LTV {(r.ltv * 100).toFixed(0)}%</>}</div>
        {conflict(p).map(t => <div key={t} className="small warn" data-date-conflict>{t}</div>)}
      </div>
      <div className="right"><b className="num">{zl(r.value)}</b></div>
      <div>
        <button onClick={() => setOpen(open === 'details' ? null : 'details')}>Szczegóły i zmiany</button>{' '}
        <button onClick={() => setOpen(open === 'edit' ? null : 'edit')}>Edytuj</button>{' '}
        <button className="danger" onClick={() => confirm(`Usunąć nieruchomość „${p.name}” razem z historią wycen i najmu?`) && deleteProperty(p.id)}>Usuń</button>
      </div>
      {open === 'details' && <div style={{ flexBasis: '100%' }}><div className="held small" data-property-details>
        <p>Koszt (cena i koszty zakupu{p.share < 100 ? ', Twój udział' : ''}): <b className="num">{zl(r.cost)}</b> · zmiana wyceny ponad koszt: <b className="num">{zl(r.gain)}</b>{(!p.home || p.rent.length > 0) && <> · najem po kosztach i podatku od początku: <b className="num">{zl(r.rentNet)}</b></>}</p>
        {(y.income > 0 || y.costs > 0) && <p data-rent-year>Najem w {day.slice(0, 4)} r.: przychód <span className="num">{zl(y.income)}</span>, koszty <span className="num">{zl(y.costs)}</span>,
          podatek <span className="num">{zl(y.tax)}</span> ({p.rentTax.mode === 'ryczałt' ? 'ryczałt 8,5% do 100 000 zł przychodu w roku, 12,5% powyżej' : `stawka ${String(p.rentTax.rate).replace('.', ',')}% od dochodu`}), na rękę <b className="num">{zl(y.net)}</b>.</p>}
        <p className="muted">{r.taxFreeFrom <= day ? 'Sprzedaż nie podlega już podatkowi od dochodu ze sprzedaży (minęło 5 lat od końca roku zakupu).'
          : `Sprzedaż przed ${date(r.taxFreeFrom)} podlega 19% podatku od dochodu (PIT-39), z możliwą ulgą mieszkaniową. Od tego dnia jest wolna od tego podatku.`}</p>
        <Events title="Wycena ręczna" amountLabel="Wycena całej nieruchomości, zł" from={p.bought} hint="Wycena wpisana ręcznie wygrywa z szacunkiem według średnich NBP. Usuń ją, żeby wrócić do szacunku."
          rows={[...p.valuations].sort((a, b) => b.date.localeCompare(a.date)).map(x => ({ ...x, day: x.date }))} label={x => zl(x.amount!)}
          onAdd={(d, v) => changeProperty(p.id, c => ({ ...c, valuations: [...without(c.valuations, 'date', d), { date: d, amount: v }] }))}
          onRemove={d => changeProperty(p.id, c => ({ ...c, valuations: without(c.valuations, 'date', d) }))} />
        {(!p.home || p.rent.length > 0) && <RentForm p={p} />}
      </div></div>}
      {open === 'edit' && <div style={{ flexBasis: '100%' }}><PropertyForm edit={p} cities={cities} onDone={() => setOpen(null)} /></div>}
    </div>)
}

export function PropertiesCard({ items, rates }: { items: WealthItem[]; rates: Rates | undefined }) {
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState<string | null>(null)
  // aktywa wyceniane kwotą zapisane w ręcznych stanach rachunków inwestycyjnych (#106 B) – do przeniesienia za zgodą użytkownika
  const assets: FromAsset[] = useLive(async () => {
    const [snaps, accounts, costs, dates] = await Promise.all([db.snapshots.toArray(), db.accounts.toArray(), db.meta.get('reportCosts'), db.meta.get('reportDates')])
    const symbols = new Set(snaps.flatMap(s => s.positions.filter(p => p.category === 'Aktywo (kwota)').map(p => p.symbol)))
    if (!symbols.size) return []
    const tx = await db.tx.where('symbol').anyOf([...symbols]).toArray()
    return movableAssets(snaps, tx, { reportCosts: costs?.value as Record<string, number> | undefined, reportDates: dates?.value as Record<string, string> | undefined })
      .map(a => ({ ...a, label: accounts.find(x => x.key === a.account)?.label ?? a.account }))
  }) ?? []
  const has = items.some(w => w.kind === 'property')
  const ix: PriceIndex | null | undefined = usePriceIndex(has)
  const day = today()
  const loans = loansSummary(items, day, c => rates?.[c] ?? null)
  const sum = propertiesSummary(items, ix ?? null, day, id => loans.rows.filter(r => r.item.collateral === id).reduce((s, r) => s + (r.pln ?? 0), 0))
  const cities = [...new Set([...NBP_CITIES, ...(ix ? Object.keys(ix.cities) : [])])].sort((a, b) => a.localeCompare(b, 'pl')).concat(OTHER_CITY)
  return (
    <div className="card" id="nieruchomosci"><h3>Nieruchomości</h3>
      <p className="small muted">Twoje mieszkanie lub dom oraz nieruchomości pod wynajem. Wycena to szacunek: cena zakupu przeliczona zmianą średnich cen transakcyjnych rynku wtórnego w mieście (dane NBP, kwartalne, z opóźnieniem około trzech miesięcy). Wycena ręczna zawsze wygrywa. Nieruchomości nie wchodzą do wyniku inwestycji.</p>
      {sum.rows.length > 0 && <div className="kpis">
        <div className="kpi" data-kpi="nieruchomosci"><span>Wartość nieruchomości</span><b className="num">{zl(sum.value)}</b></div>
        <div className="kpi" data-kpi="wynik-nieruchomosci"><span>Wynik nieruchomości</span><b className="num">{zl(sum.result)}</b></div>
        {(sum.rentYear.income > 0 || sum.rentYear.costs > 0) && <div className="kpi" data-kpi="najem"><span>Najem na rękę w {day.slice(0, 4)} r.</span><b className="num">{zl(sum.rentYear.net)}</b></div>}
      </div>}
      {has && ix === null && <p className="small warn" data-no-index>Brak danych o cenach NBP (plik nie został jeszcze opublikowany albo nie ma połączenia). Nieruchomości bez wyceny ręcznej są pokazane w cenie zakupu.</p>}
      {ix && <p className="small muted">Dane o cenach: {ix.source}, ostatni kwartał {quarterPl(ix.quarters[ix.quarters.length - 1])}.</p>}
      <div className="list">{sum.rows.map(r => <PropertyLine key={r.item.id} r={r} day={day} cities={cities} />)}</div>
      {!sum.rows.length && !adding && <p className="small muted">Brak wpisów.</p>}
      {adding ? <PropertyForm cities={cities} onDone={() => setAdding(false)} /> : <button onClick={() => setAdding(true)}>+ Dodaj nieruchomość</button>}
      {assets.length > 0 && <div data-account-assets style={{ marginTop: 12 }}>
        <p className="small"><b>Aktywa wyceniane kwotą na rachunkach inwestycyjnych ({assets.length}).</b> Jeśli któreś z nich jest nieruchomością, możesz je tu przenieść: dostanie wycenę według cen NBP, najem i własny wynik, a zniknie z wartości i wyniku portfela inwestycji. Przed zapisem zobaczysz skutek i możesz zrezygnować. Lokatę wpisz w oszczędnościach.</p>
        <div className="list">{assets.map(a => { const k = a.account + '§' + a.symbol; return (
          <div className="row" key={k} data-account-asset={a.name}>
            <div className="grow"><b>{a.name}</b> <span className="small muted">rachunek {a.label} · stan na {date(a.asOf)}</span>
              {a.skip && <div className="small muted">Nie da się przenieść: {a.skip}.</div>}</div>
            <div className="right"><b className="num">{a.value === null ? 'brak wyceny' : zl(a.value)}</b></div>
            {!a.skip && <div><button onClick={() => setMoving(moving === k ? null : k)}>Przenieś do nieruchomości…</button></div>}
            {moving === k && !a.skip && <div style={{ flexBasis: '100%' }}><PropertyForm from={a} cities={cities} onDone={() => setMoving(null)} /></div>}
          </div>) })}</div>
      </div>}
    </div>)
}
