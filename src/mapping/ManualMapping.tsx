/**
 * Kreator ręcznego mapowania pliku, którego aplikacja nie rozpoznała.
 * Kroki: propozycja → plik i wiersz nagłówków → przypisanie kolumn → oznaczenia operacji (co w pliku znaczy kupno, wpłata…) → walidacja
 * → 3 losowe wiersze → import → pytanie o schemat.
 * Do chwili kliknięcia „Załaduj” nic nie jest zapisywane. Zapis wykonuje funkcja importu przekazana przez aplikację.
 */
import { useMemo, useState } from 'react'
import { TX_PL, TX_TYPES, type TxType } from '../core/types'
import { cellText, columnLetter, columnsOf, DELIM_PL, guessHeaderRow, readTable, type Column, type Table, type XlsxReader } from './read'
import { DATE_ORDER_PL, type DateOrder, type Decimal } from './parse'
import { FIELDS, mappingProblems, refreshFormats, requiredFields, sampleRows, suggestMapping, templateFile, typeValues, validate, 
  type FieldDef, type FieldKey, type Mapping, type RowResult, type Source, type TypeChoice, type Validation } from './convert'
import { issueUrl, issuesBase, schemaReport } from './share'
import { loadMapping, saveMapping } from './store'
import './mapping.css'

export interface ManualMappingProps {
  /** Plik, którego import się nie powiódł. */
  file: File
  /** Komunikat błędu importu – pokazywany przy propozycji. */
  reason?: string
  /** Funkcja importu aplikacji (`importFile` z importera). Dostaje plik w układzie szablonu CSV. */
  importFile: (file: File) => Promise<string>
  /** Czytnik arkuszy xlsx (ten sam, którego używa importer). Bez niego kreator obsługuje pliki tekstowe. */
  readXlsx?: XlsxReader
  /** Koniec pracy kreatora: z komunikatem importu albo bez (rezygnacja). */
  onClose: (result?: string) => void
  /** Import wstrzymany przez aplikację (np. pytanie o rachunek): `true` = aplikacja przejęła plik i dokończy sama. */
  onHeld?: (error: unknown, file: File) => boolean
  /** Adres nowego zgłoszenia; domyślnie wynika z adresu aplikacji. `null` = tylko kopiowanie treści. */
  issuesUrl?: string | null
  build?: string
  /** Losowość próbki – do testów. */
  random?: () => number
}

type Step = 'offer' | 'header' | 'map' | 'types' | 'check' | 'sample' | 'done'
const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF', 'CZK', 'SEK', 'NOK', 'DKK', 'HUF']
const colLabel = (c: Column) => `${columnLetter(c.index)}: ${c.name || '(bez nazwy)'}${c.samples.length ? ` – np. ${c.samples.join(', ').slice(0, 40)}` : ''}`
const num = (n: number | null) => n === null ? '' : String(n).replace('.', ',')

function FieldRow({ f, required, columns, value, onChange }: { f: FieldDef; required: boolean; columns: Column[]; value: Source | undefined; onChange: (s: Source | undefined) => void }) {
  const sel = !value ? '' : 'col' in value ? `c${value.col}` : 'const'
  const missing = required && (!value || ('value' in value && !value.value.trim()))
  return (
    <tr className={missing ? 'warn' : ''}>
      <td><b>{f.label}</b>{required ? ' *' : ''}<div className="muted">{f.hint}</div></td>
      <td>
        <select aria-label={f.label} value={sel} onChange={e => {
          const v = e.target.value
          onChange(v === '' ? undefined : v === 'const' ? { value: '' } : { col: Number(v.slice(1)) })
        }}>
          <option value="">{required ? '— wybierz —' : '— brak —'}</option>
          {columns.map(c => <option key={c.index} value={`c${c.index}`}>{colLabel(c)}</option>)}
          {f.constant && <option value="const">jedna wartość dla całego pliku…</option>}
        </select>
        {value && 'value' in value && (f.constant === 'type'
          ? <select aria-label={`${f.label} – wartość`} value={value.value} onChange={e => onChange({ value: e.target.value })}>
              <option value="">— wybierz typ —</option>{TX_TYPES.map(t => <option key={t} value={t}>{TX_PL[t]}</option>)}
            </select>
          : f.constant === 'currency'
            ? <select aria-label={`${f.label} – wartość`} value={value.value} onChange={e => onChange({ value: e.target.value })}>
                <option value="">— wybierz walutę —</option>{CURRENCIES.map(c => <option key={c}>{c}</option>)}
              </select>
            : <input aria-label={`${f.label} – wartość`} value={value.value} placeholder={f.key === 'rachunek' ? 'numer albo nazwa rachunku' : ''} onChange={e => onChange({ value: e.target.value })} />)}
      </td>
    </tr>
  )
}

function MappedTable({ rows }: { rows: RowResult[] }) {
  return (
    <div className="scroll"><table className="t small mm-sample">
      <thead><tr><th>Wiersz</th><th>Data</th><th>Typ</th><th>Rachunek</th><th>Papier</th><th>Ilość</th><th>Cena</th><th>Kwota</th><th>Prowizja</th><th>Waluta</th></tr></thead>
      <tbody>{rows.map(r => { const x = r.row!; return (
        <tr key={r.line}>
          <td>{r.line}</td><td>{x.data}</td><td>{TX_PL[x.typ]}</td><td>{x.broker} {x.rachunek}</td><td>{x.symbol}{x.nazwa && x.nazwa !== x.symbol ? ` (${x.nazwa})` : ''}</td>
          <td>{num(x.ilosc)}</td><td>{num(x.cena)}</td><td>{num(x.kwota)}</td><td>{num(x.prowizja)}</td><td>{x.waluta}</td>
        </tr>) })}</tbody>
    </table></div>
  )
}

export function ManualMapping(p: ManualMappingProps) {
  const [step, setStep] = useState<Step>('offer')
  const [file, setFile] = useState(p.file)
  const [table, setTable] = useState<Table | null>(null)
  const [sheet, setSheet] = useState('')
  const [header, setHeader] = useState(0)
  const [columns, setColumns] = useState<Column[]>([])
  const [mapping, setMapping] = useState<Mapping | null>(null)
  const [remembered, setRemembered] = useState(false)
  const [check, setCheck] = useState<Validation | null>(null)
  const [skipBad, setSkipBad] = useState(false)
  const [dateOk, setDateOk] = useState(false)
  const [sample, setSample] = useState<RowResult[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [held, setHeld] = useState(false)
  const [dict, setDict] = useState(true)
  const [copied, setCopied] = useState(false)

  const rows = useMemo(() => table?.sheets.find(s => s.name === sheet)?.rows ?? [], [table, sheet])
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn() } catch (e: any) { setError(e?.message ?? String(e)) } finally { setBusy(false) } }

  /** Krok 2.1: odczyt pliku i propozycja wiersza nagłówków. */
  const open = (f: File) => run(async () => {
    const t = await readTable(f, p.readXlsx)
    const first = t.sheets.find(s => s.rows.some(r => (r ?? []).some(c => cellText(c) !== ''))) ?? t.sheets[0]
    if (!first) throw new Error('plik jest pusty')
    setFile(f); setTable(t); setSheet(first.name); setHeader(guessHeaderRow(first.rows)); setStep('header')
  })
  /** Krok 2.2: ponowny odczyt pliku i pobranie nazw kolumn ze wskazanego wiersza. */
  const readColumns = () => run(async () => {
    const t = await readTable(file, p.readXlsx)
    const r = t.sheets.find(s => s.name === sheet)?.rows ?? []
    const cols = columnsOf(r, header)
    if (cols.length < 2) throw new Error(`w wierszu ${header + 1} nie widzę nazw kolumn – wskaż inny wiersz`)
    const saved = await loadMapping(cols).catch(() => null)
    setTable(t); setColumns(cols); setRemembered(!!saved)
    setMapping(saved ? refreshFormats(r, { ...saved, sheet, header }) : suggestMapping(sheet, r, header, cols))
    setStep('map')
  })
  const change = (m: Mapping) => setMapping(refreshFormats(rows, m))
  const setField = (k: FieldKey, s: Source | undefined) => {
    if (!mapping) return
    const fields = { ...mapping.fields }
    if (s) fields[k] = s; else delete fields[k]
    // nowa kolumna daty albo liczb: format wykrywany od nowa
    setMapping(refreshFormats(rows, { ...mapping, fields }, k === 'data' || k === 'ilosc' || k === 'cena' || k === 'kwota' || k === 'prowizja'))
  }
  const problems = useMemo(() => mapping ? mappingProblems(rows, mapping) : [], [rows, mapping])
  /** Braki samego przypisania kolumn (krok 2) – oznaczenia operacji mają własny krok. */
  const columnProblems = useMemo(() => mapping ? mappingProblems(rows, mapping, true) : [], [rows, mapping])
  /** Typ operacji jest w kolumnie pliku: kreator ma dodatkowy krok „jak plik oznacza operacje”. */
  const hasTypes = !!mapping?.fields.typ && 'col' in mapping.fields.typ
  const total = hasTypes ? 5 : 4
  const no = (s: Step) => ({ header: 1, map: 2, types: 3, check: hasTypes ? 4 : 3, sample: hasTypes ? 5 : 4 } as Record<string, number>)[s]
  const typeColumn = hasTypes ? columns.find(c => c.index === (mapping!.fields.typ as { col: number }).col)?.name || '(bez nazwy)' : ''
  const required = useMemo(() => mapping ? requiredFields(rows, mapping) : [], [rows, mapping])
  const types = useMemo(() => mapping ? typeValues(rows, mapping) : [], [rows, mapping])

  /** Krok 2.4 → 3: zatwierdzenie całego mapowania i walidacja danych. */
  const confirm = () => { if (!mapping || problems.length) return; setCheck(validate(rows, mapping)); setSkipBad(false); setDateOk(false); setStep('check') }
  const draw = (v: Validation) => setSample(sampleRows(v, 3, p.random))
  const canLoad = !!check && check.ok > 0 && (check.errors === 0 || skipBad) && (!check.dateAmbiguous || dateOk)

  /** Krok 5: zapis przez importer aplikacji. */
  const load = () => run(async () => {
    if (!check || !mapping) return
    const out = templateFile(file, check)
    try {
      const msg = await p.importFile(out)
      setResult(msg)
    } catch (e) {
      if (!p.onHeld?.(e, out)) throw e
      setHeld(true)
    }
    await saveMapping(columns, mapping).catch(() => {})
    setStep('done')
  })

  const base = p.issuesUrl !== undefined ? p.issuesUrl : typeof location !== 'undefined' ? issuesBase(location) : null
  const report = useMemo(() => step === 'done' && table && mapping ? schemaReport(table, rows, columns, mapping, { typeDictionary: dict, build: p.build }) : null, [step, table, rows, columns, mapping, dict, p.build])

  const Back = ({ to }: { to: Step }) => <button onClick={() => { setError(''); setStep(to) }} disabled={busy}>Wstecz</button>
  const Cancel = () => <button onClick={() => p.onClose()} disabled={busy}>Pomiń plik</button>

  return (
    <div className="held mm">
      {step === 'offer' && <>
        <p><b>{file.name}</b> – nie rozpoznałem tego pliku{p.reason ? ` (${p.reason})` : ''}. Nic nie zostało zapisane.</p>
        <p className="small">Możesz ręcznie wskazać, w których kolumnach są dane potrzebne aplikacji. Przed zapisem zobaczysz wynik sprawdzenia i przykładowe wiersze.</p>
        <div className="row mm-actions"><Cancel /><button className="primary" disabled={busy} onClick={() => open(file)}>Zmapuj ręcznie</button></div>
      </>}

      {step === 'header' && table && <>
        <p><b>Krok 1.</b> Plik <b>{file.name}</b>{table.kind === 'csv' ? ` (pola rozdziela ${DELIM_PL[table.delimiter ?? ''] ?? 'inny znak'})` : ''}. Wskaż wiersz z nazwami kolumn – to nie zawsze pierwszy wiersz.</p>
        <div className="mm-form">
          <label>Inny plik
            <input type="file" accept=".csv,.txt,.tsv,.xlsx" onChange={e => { const f = e.target.files?.[0]; if (f) void open(f) }} />
          </label>
          {table.sheets.length > 1 && <label>Arkusz
            <select value={sheet} onChange={e => { setSheet(e.target.value); setHeader(guessHeaderRow(table.sheets.find(s => s.name === e.target.value)?.rows ?? [])) }}>
              {table.sheets.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
            </select>
          </label>}
          <label>Wiersz z nazwami kolumn
            <input type="number" min={1} max={Math.max(1, rows.length)} value={header + 1} onChange={e => setHeader(Math.max(0, Math.min(rows.length - 1, Number(e.target.value) - 1)))} />
          </label>
        </div>
        <p className="small muted">Początek pliku – kliknij wiersz z nazwami kolumn:</p>
        <div className="scroll"><table className="small mm-preview">
          <tbody>{rows.slice(0, Math.max(15, header + 4)).map((r, i) => (
            <tr key={i} className={i === header ? 'mm-head' : i < header ? 'mm-above' : ''} onClick={() => setHeader(i)}>
              <th>{i + 1}</th>{Array.from({ length: Math.min(12, Math.max(...rows.slice(0, 15).map(x => x?.length ?? 0), 1)) }, (_, j) => <td key={j}>{cellText(r?.[j]).slice(0, 28)}</td>)}
            </tr>))}</tbody>
        </table></div>
        <div className="row mm-actions"><Cancel /><button className="primary" disabled={busy || !rows.length} onClick={readColumns}>Wczytaj kolumny z wiersza {header + 1}</button></div>
      </>}

      {step === 'map' && mapping && <>
        <p><b>Krok 2 z {total}.</b> Przypisz kolumny pliku do danych aplikacji. Gwiazdka oznacza dane wymagane.{remembered ? ' Wczytałem przypisanie zapamiętane dla pliku o takich samych kolumnach.' : ''}</p>
        {([['Wymagane', true], ['Opcjonalne', false]] as const).map(([title, req]) => (
          <fieldset className="mm-set" key={title}>
            <legend>{title}</legend>
            <div className="scroll"><table className="small mm-map">
              <thead><tr><th>Dane aplikacji</th><th>Kolumna w pliku</th></tr></thead>
              <tbody>{FIELDS.filter(f => required.includes(f.key) === req).map(f =>
                <FieldRow key={f.key} f={f} required={req} columns={columns} value={mapping.fields[f.key]} onChange={s => setField(f.key, s)} />)}</tbody>
            </table></div>
          </fieldset>))}
        <fieldset className="mm-set">
          <legend>Format danych</legend>
          <div className="mm-form">
            <label>Układ daty
              <select value={mapping.dateOrder} onChange={e => change({ ...mapping, dateOrder: e.target.value as DateOrder })}>
                {(Object.keys(DATE_ORDER_PL) as DateOrder[]).map(o => <option key={o} value={o}>{DATE_ORDER_PL[o]}</option>)}
              </select>
            </label>
            <label>Separator dziesiętny
              <select value={mapping.decimal} onChange={e => change({ ...mapping, decimal: e.target.value as Decimal })}>
                <option value=",">przecinek (1 234,56)</option><option value=".">kropka (1,234.56)</option>
              </select>
            </label>
          </div>
          <label className="mm-check"><input type="checkbox" checked={mapping.unsigned} onChange={e => change({ ...mapping, unsigned: e.target.checked })} />
            Kwoty w pliku są bez znaku – wypłatom, opłatom i podatkom nadaj minus według typu operacji</label>
        </fieldset>
        {columnProblems.length > 0 && <ul className="small warn mm-problems">{columnProblems.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        <div className="row mm-actions"><Back to="header" /><Cancel />
          {hasTypes ? <button className="primary" disabled={busy || columnProblems.length > 0} onClick={() => { setError(''); setStep('types') }}>Dalej: oznaczenia operacji</button>
            : <button className="primary" disabled={busy || problems.length > 0} onClick={confirm}>Zatwierdź mapowanie</button>}
        </div>
      </>}

      {step === 'types' && mapping && (() => {
        const unknown = types.filter(v => !v.known), known = types.filter(v => v.known)
        const row = (v: typeof types[number], example: boolean) => (
          <tr key={v.key} className={mapping.types[v.key] ? '' : 'warn'}>
            <td><b>{v.text}</b> <span className="muted">({v.count} {v.count === 1 ? 'wiersz' : 'wierszy'})</span>
              {example && <div className="muted mm-example">np. wiersz {v.line}: {(rows[v.line - 1] ?? []).map(cellText).filter(Boolean).join(' · ').slice(0, 140)}</div>}</td>
            <td><select aria-label={`Typ dla ${v.text}`} value={mapping.types[v.key] ?? ''} onChange={e => {
              const t = { ...mapping.types }
              if (e.target.value) t[v.key] = e.target.value as TypeChoice; else delete t[v.key]
              change({ ...mapping, types: t })
            }}>
              <option value="">— wybierz —</option>
              {TX_TYPES.map(t => <option key={t} value={t}>{TX_PL[t as TxType]}</option>)}
              <option value="SKIP">pomiń takie wiersze</option>
            </select></td>
          </tr>)
        const head = <thead><tr><th>Oznaczenie w pliku</th><th>Operacja w aplikacji</th></tr></thead>
        return <>
          <p><b>Krok 3 z {total}.</b> Przeanalizowałem kolumnę <b>{typeColumn}</b>: {types.length === 1 ? 'jedno oznaczenie operacji' : `${types.length} różnych oznaczeń operacji`}, z tego {known.length} rozpoznanych.
            {unknown.length > 0 ? ` Wskaż, czym ${unknown.length === 1 ? 'jest pozostałe' : `jest pozostałych ${unknown.length}`} – przy każdym jest przykładowy wiersz z pliku.` : ' Niczego nie musisz wskazywać – sprawdź tylko, czy rozpoznałem je dobrze.'}</p>
          {unknown.length > 0 && <fieldset className="mm-set">
            <legend>Do wskazania ({unknown.length})</legend>
            <div className="scroll"><table className="small mm-map">{head}<tbody>{unknown.map(v => row(v, true))}</tbody></table></div>
          </fieldset>}
          {known.length > 0 && <fieldset className="mm-set">
            <legend>Rozpoznane ({known.length}) – do sprawdzenia</legend>
            <div className="scroll"><table className="small mm-map">{head}<tbody>{known.map(v => row(v, false))}</tbody></table></div>
          </fieldset>}
          {problems.length > 0 && <ul className="small warn mm-problems">{problems.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          <div className="row mm-actions"><Back to="map" /><Cancel /><button className="primary" disabled={busy || problems.length > 0} onClick={confirm}>Zatwierdź mapowanie</button></div>
        </>
      })()}

      {step === 'check' && check && <>
        <p><b>Krok {no('check')} z {total}.</b> Sprawdziłem dane z pliku po mapowaniu. Nic jeszcze nie zostało zapisane.</p>
        <ul className="small">
          <li><b>{check.ok}</b> {check.ok === 1 ? 'wiersz poprawny' : 'wierszy poprawnych'}</li>
          {check.errors > 0 && <li className="warn"><b>{check.errors}</b> z błędami</li>}
          {check.skipped > 0 && <li>{check.skipped} pominiętych według przypisania typów</li>}
          {check.empty > 0 && <li>{check.empty} pustych</li>}
        </ul>
        <div className="scroll"><table className="t small">
          <thead><tr><th>Kolumna</th><th>Wypełnione</th><th>Odczytane</th></tr></thead>
          <tbody>{check.checks.map(c => <tr key={c.field} className={c.readable < c.filled ? 'warn' : ''}><td>{c.label}</td><td>{c.filled}</td><td>{c.readable}{c.readable < c.filled ? ` – ${c.filled - c.readable} nie daje się odczytać` : ''}</td></tr>)}</tbody>
        </table></div>
        {check.errors > 0 && <>
          <p className="small"><b>Wiersze z błędami</b> (numer wiersza w pliku):</p>
          <ul className="small mm-errors">{check.results.filter(r => r.status === 'error').slice(0, 20).map(r => <li key={r.line}>wiersz {r.line}: {r.errors.join('; ')}</li>)}
            {check.errors > 20 && <li>…i {check.errors - 20} więcej</li>}</ul>
          {check.ok > 0 && <label className="mm-check"><input type="checkbox" checked={skipBad} onChange={e => setSkipBad(e.target.checked)} />
            Pomiń {check.errors === 1 ? 'ten wiersz' : `te ${check.errors} wierszy`} i załaduj tylko poprawne</label>}
        </>}
        {check.dateAmbiguous && mapping && <label className="mm-check warn"><input type="checkbox" checked={dateOk} onChange={e => setDateOk(e.target.checked)} />
          W każdej dacie dzień i miesiąc można zamienić miejscami. Potwierdzam układ: {DATE_ORDER_PL[mapping.dateOrder]}</label>}
        {check.ok === 0 && <p className="small warn">Żaden wiersz nie jest poprawny – wróć i popraw mapowanie.</p>}
        <div className="row mm-actions"><Back to={hasTypes ? 'types' : 'map'} /><Cancel /><button className="primary" disabled={!canLoad} onClick={() => { draw(check); setStep('sample') }}>Pokaż przykładowe wiersze</button></div>
      </>}

      {step === 'sample' && check && <>
        <p><b>Krok {no('sample')} z {total}.</b> Tak aplikacja odczytała {sample.length === 1 ? 'losowy wiersz' : `${sample.length} losowe wiersze`} z pliku. Porównaj je z plikiem (kolumna „Wiersz” to numer wiersza w pliku).</p>
        <MappedTable rows={sample} />
        {sample.some(r => r.notes.length > 0) && <ul className="small muted">{sample.filter(r => r.notes.length).map(r => <li key={r.line}>wiersz {r.line}: {r.notes.join('; ')}</li>)}</ul>}
        <div className="row mm-actions">
          <Back to="check" />
          {check.ok > 3 && <button disabled={busy} onClick={() => draw(check)}>Wylosuj inne</button>}
          <Cancel />
          <button className="primary" disabled={busy} onClick={load}>Zgadza się – załaduj {check.ok === 1 ? '1 wiersz' : `wszystkie ${check.ok} wierszy`}</button>
        </div>
      </>}

      {step === 'done' && report && <>
        <p>{held ? <>⏸ <b>{file.name}</b>: import czeka na Twoją decyzję na karcie obok.</> : <>✓ <b>{file.name}</b>: {result}</>}</p>
        <p><b>Czy mogę przekazać autorowi schemat tego mapowania?</b> Pomoże to dodać automatyczną obsługę takich plików.</p>
        <p className="small">Aplikacja niczego nie wysyła sama. Poniżej jest pełna treść zgłoszenia: nazwy kolumn, przypisania, formaty i – jeśli zostawisz zaznaczenie poniżej – oznaczenia operacji. Bez kwot, dat, papierów, nazwy pliku i numeru rachunku.
          {base ? ' Przycisk otworzy nowe zgłoszenie na GitHubie z tą treścią – wyślesz je ze swojego konta.' : ' Możesz skopiować treść i przekazać ją autorowi.'}</p>
        {types.length > 0 && mapping?.fields.typ && 'col' in mapping.fields.typ && <label className="mm-check"><input type="checkbox" checked={dict} onChange={e => setDict(e.target.checked)} />
          Dołącz oznaczenia operacji z pliku i ich znaczenie (np. „{types[0].text}”) – bez nich autor nie doda automatycznej obsługi takiego pliku</label>}
        <pre className="mm-report small">{report.title}{'\n\n'}{report.body}</pre>
        <div className="row mm-actions">
          <button onClick={() => p.onClose(result || undefined)}>Nie, dziękuję</button>
          <button onClick={() => { void navigator.clipboard?.writeText(`${report.title}\n\n${report.body}`).then(() => setCopied(true)) }}>{copied ? 'Skopiowano' : 'Skopiuj treść'}</button>
          {base && <a className="btn primary" href={issueUrl(base, report)} target="_blank" rel="noopener noreferrer" onClick={() => p.onClose(result || undefined)}>Otwórz zgłoszenie na GitHubie</a>}
        </div>
      </>}

      {error && <p className="small warn mm-error">{error}</p>}
    </div>
  )
}
