/** Import pliku o nieznanym albo niepewnym układzie: użytkownik wskazuje format, arkusz, wiersz nagłówka
 *  i kolumny. Nic nie jest zapisywane, dopóki nie kliknie „Importuj”. Wybór zostaje zapamiętany. */
import { useMemo, useState } from 'react'
import { cellText, matchHeader, type RoleDef, type SheetLayout } from '../core/parsers/columns'
import { XTB_CASH, XTB_OPEN, type XtbLayout, type XtbNeed } from '../core/parsers/xtbLedger'
import type { Sheet } from '../core/parsers/xtb'

export type MappingHeld = { file: File; sheets: Sheet[]; need: XtbNeed }

const letter = (j: number) => (j >= 26 ? String.fromCharCode(64 + Math.floor(j / 26)) : '') + String.fromCharCode(65 + (j % 26))

/** Wybór arkusza, wiersza nagłówka i kolumn dla jednej roli (np. operacje gotówkowe). */
function RoleEditor({ role, sheets, value, onChange, flagged, optional }: {
  role: RoleDef; sheets: Sheet[]; value: SheetLayout | null; onChange: (l: SheetLayout | null) => void; flagged: string[]; optional?: boolean
}) {
  const rows = sheets.find(s => s.sheet === value?.sheet)?.data ?? []
  const head = value ? rows[value.header] ?? [] : []
  const width = Math.max(head.length, ...rows.slice(value ? value.header + 1 : 0, (value?.header ?? 0) + 4).map(r => r?.length ?? 0))
  const sample = (j: number) => rows.slice((value?.header ?? 0) + 1).map(r => cellText(r?.[j])).filter(Boolean).slice(0, 2).join(', ')
  /** Zmiana arkusza lub wiersza nagłówka = nowa propozycja kolumn z automatu. */
  const guess = (sheet: string, header: number): SheetLayout => {
    const r = sheets.find(s => s.sheet === sheet)?.data[header] ?? []
    return { sheet, header, cols: matchHeader(r, role.fields, {}, '').cols }
  }
  const bestRow = (sheet: string) => {
    const d = sheets.find(s => s.sheet === sheet)?.data ?? []
    let best = 0, score = -1
    for (let i = 0; i < Math.min(d.length, 60); i++) { const m = matchHeader(d[i], role.fields, {}, ''); if (m.score > score) { score = m.score; best = i } }
    return best
  }
  const used = value ? Object.values(value.cols) : []
  return (
    <fieldset className="mapping">
      <legend>{role.label}{optional ? ' – opcjonalnie' : ''}</legend>
      <label>Arkusz{' '}
        <select value={value?.sheet ?? ''} onChange={e => onChange(e.target.value ? guess(e.target.value, bestRow(e.target.value)) : null)}>
          {optional && <option value="">— brak (bez kontroli stanu) —</option>}
          {!optional && !value && <option value="">— wybierz —</option>}
          {sheets.map(s => <option key={s.sheet} value={s.sheet}>{s.sheet}</option>)}
        </select>
      </label>
      {value && <>
        {' '}<label>Wiersz nagłówka{' '}
          <input type="number" min={1} max={rows.length} value={value.header + 1} style={{ width: '5em' }}
            onChange={e => { const h = Math.max(0, Math.min(rows.length - 1, Number(e.target.value) - 1)); onChange(guess(value.sheet, h)) }} />
        </label>
        <div className="muted small">Nagłówek: {head.map(cellText).filter(Boolean).join(' · ') || '(pusty wiersz)'}</div>
        <div className="scroll"><table className="small">
          <thead><tr><th>Potrzebuję</th><th>Kolumna w pliku</th></tr></thead>
          <tbody>{role.fields.map(f => {
            const j = value.cols[f.key]
            const dup = j !== undefined && used.filter(x => x === j).length > 1
            const warn = flagged.includes(f.key) || dup || (f.required && j === undefined)
            return (
              <tr key={f.key} className={warn ? 'warn' : ''}>
                <td><b>{f.label}</b>{f.required ? ' *' : ''}{f.hint && <div className="muted">{f.hint}</div>}</td>
                <td>
                  <select value={j ?? ''} onChange={e => {
                    const cols = { ...value.cols }
                    if (e.target.value === '') delete cols[f.key]; else cols[f.key] = Number(e.target.value)
                    onChange({ ...value, cols })
                  }}>
                    <option value="">{f.required ? '— wybierz —' : '— brak —'}</option>
                    {Array.from({ length: width }, (_, k) => k).map(k => (
                      <option key={k} value={k}>{letter(k)}: {cellText(head[k]) || '(bez nazwy)'}{sample(k) ? ` – np. ${sample(k).slice(0, 40)}` : ''}</option>))}
                  </select>
                  {dup && <div className="warn">ta sama kolumna wybrana dwa razy</div>}
                  {!dup && flagged.includes(f.key) && j !== undefined && <div className="warn">dopasowanie niepewne – sprawdź</div>}
                </td>
              </tr>)
          })}</tbody>
        </table></div>
      </>}
    </fieldset>
  )
}

export function ColumnMappingCard({ h, onSubmit, onSkip, onManual }: {
  h: MappingHeld
  onSubmit: (layout: XtbLayout, remember: boolean) => Promise<void>
  onSkip: () => void
  /** Plik innego brokera: przejście do ręcznego mapowania kolumn (src/mapping). */
  onManual?: () => void
}) {
  const n = h.need
  const [format, setFormat] = useState<'' | 'xtb' | 'other'>(n.recognized ? 'xtb' : '')
  const [cash, setCash] = useState<SheetLayout | null>(n.guess.cash ?? null)
  const [open, setOpen] = useState<SheetLayout | null>(n.guess.open ?? null)
  const [number, setNumber] = useState(n.guess.number ?? '')
  const [currency, setCurrency] = useState(n.guess.currency ?? '')
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const problems = useMemo(() => {
    const p: string[] = []
    const check = (role: RoleDef, l: SheetLayout | null) => {
      if (!l) return
      const miss = role.fields.filter(f => f.required && !(f.key in l.cols)).map(f => f.label)
      if (miss.length) p.push(`${role.label}: wskaż ${miss.join(', ')}`)
      const v = Object.values(l.cols)
      if (new Set(v).size !== v.length) p.push(`${role.label}: ta sama kolumna wybrana dla dwóch danych`)
    }
    if (!cash) p.push('wybierz arkusz z operacjami gotówkowymi')
    check(XTB_CASH, cash); check(XTB_OPEN, open)
    if (cash && open && cash.sheet === open.sheet) p.push('operacje i pozycje muszą być w różnych arkuszach')
    if (!number.trim()) p.push('wpisz numer rachunku')
    if (!/^[A-Z]{3}$/.test(currency)) p.push('wybierz walutę rachunku')
    return p
  }, [cash, open, number, currency])

  return (
    <div className="held">
      <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. {n.recognized
        ? 'Układ pliku różni się od znanego eksportu XTB. Sprawdź, w których kolumnach są potrzebne dane.'
        : 'Nie rozpoznałem tego pliku.'}</p>
      {n.reasons.length > 0 && <ul className="small">{n.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      <label>Jaki to plik?{' '}
        <select value={format} onChange={e => setFormat(e.target.value as typeof format)}>
          <option value="">— wybierz —</option>
          <option value="xtb">XTB – historia rachunku (xStation › Historia › Eksport), też IKE / IKZE</option>
          <option value="other">Inny broker albo inny plik</option>
        </select>
      </label>
      {format === 'other' && (onManual
        ? <p className="small">Tego formatu aplikacja nie rozpoznaje sama. Możesz ręcznie wskazać, w których kolumnach są dane operacji. <button onClick={onManual}>Zmapuj ręcznie</button></p>
        : <p className="small">Tego formatu aplikacja jeszcze nie obsługuje. Przepisz dane do szablonu CSV (Import plików › Skąd wziąć pliki › Pobierz szablon)
        albo przekaż przykładowy plik bez danych osobowych, żeby dodać jego obsługę.</p>)}
      {format === 'xtb' && <>
        <p className="small muted">Gwiazdka oznacza dane niezbędne. Przy każdej kolumnie widać przykładowe wartości z pliku.</p>
        <RoleEditor role={XTB_CASH} sheets={h.sheets} value={cash} onChange={setCash} flagged={[...n.missing.cash, ...n.unsure.cash]} />
        <RoleEditor role={XTB_OPEN} sheets={h.sheets} value={open} onChange={setOpen} flagged={[...n.missing.open, ...n.unsure.open]} optional />
        <div className="row small">
          <label>Numer rachunku <input value={number} onChange={e => setNumber(e.target.value.trim())} style={{ width: '9em' }} /></label>
          <label>Waluta rachunku{' '}
            <select value={currency} onChange={e => setCurrency(e.target.value)}>
              <option value="">—</option>{['PLN', 'EUR', 'USD', 'GBP', 'CHF', 'CZK', 'HUF'].map(c => <option key={c}>{c}</option>)}
            </select>
          </label>
        </div>
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ width: 'auto' }} checked={remember} onChange={e => setRemember(e.target.checked)} /> Zapamiętaj ten układ dla kolejnych plików</label>
        {problems.length > 0 && <ul className="small warn">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      </>}
      <div className="row">
        <button onClick={onSkip} disabled={busy}>Pomiń plik</button>
        {format === 'xtb' && <button className="primary" disabled={busy || problems.length > 0}
          onClick={async () => { setBusy(true); try { await onSubmit({ cash: cash!, open, number, currency }, remember) } finally { setBusy(false) } }}>
          Importuj z tym układem
        </button>}
      </div>
    </div>
  )
}
