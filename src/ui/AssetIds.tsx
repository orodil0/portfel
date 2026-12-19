import { useState } from 'react'
import { backupCurrent, db } from '../db'
import { amountIdPreview, amountUndoStatus, applyAmountIds, misplacedAmountOps, restoreMisplaced, undoAmountIds, useLive, type Model } from '../model'
import { symLabel, type AssetOp, type MisplacedOps } from '../core/assetId'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const TYPE_PL: Record<string, string> = { BUY: 'kupno', SELL: 'sprzedaż', DIVIDEND: 'dywidenda', INTEREST: 'odsetki', FEE: 'opłata', WHT: 'podatek u źródła', INTEREST_TAX: 'podatek od odsetek', DEPOSIT: 'wpłata', WITHDRAWAL: 'wypłata', TRANSFER: 'przelew', SPLIT: 'podział' }
const SOURCE_PL: Record<string, string> = { xtb: 'import XTB', mbank: 'import mBank', csv: 'import CSV', manual: 'wpis ręczny', opening: 'bilans otwarcia' }
const opText = (o: AssetOp) => `${o.date.slice(0, 10)} · ${TYPE_PL[o.type] ?? o.type}${o.quantity ? ` ${o.quantity.toLocaleString('pl-PL')} szt.` : ''} · ${o.isin ? `ISIN ${o.isin}` : 'bez ISIN'} · ${SOURCE_PL[o.source] ?? o.source}`

/** Kontrola wykonanych nadań: papier przepisany pod identyfikator aktywa przez wcześniejszą wersję – z przywróceniem symbolu. */
function Misplaced({ g, m, busy, run }: { g: MisplacedOps; m: Model; busy: boolean; run: (f: () => Promise<number>, text: (n: number) => string) => Promise<void> }) {
  const [symbol, setSymbol] = useState(g.symbol ?? '')
  const sym = symbol.trim().toUpperCase()
  return (
    <div className="small" style={{ marginBottom: 8 }}>
      <b>{m.engine.label(g.account)}</b>: {g.ops.length === 1 ? 'operacja zapisana' : 'operacje zapisane'} pod aktywem „{symLabel(g.id)}”, a {g.ops.length === 1 ? 'wygląda' : 'wyglądają'} na papier wartościowy:
      <ul>{g.ops.map(o => <li key={o.id}>{opText(o)}</li>)}</ul>
      {g.related.length > 0 && <p className="small">Zapisane dziś przy aktywie, do porównania z kopią (mogły należeć do papieru; nie są zmieniane automatycznie): {g.related.join('; ')}.</p>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label>Symbol papieru <input value={symbol} onChange={e => setSymbol(e.target.value)} placeholder="np. ABC" size={10} aria-label={`Symbol papieru dla operacji na rachunku ${m.engine.label(g.account)}`} /></label>
        <button disabled={busy || !sym || sym.startsWith('@')} onClick={() => run(() => restoreMisplaced(g, sym), n => `Przywrócono symbol ${sym}: ${n} ${n === 1 ? 'operacja' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'operacje' : 'operacji'}.`)}>Przywróć symbol papieru</button>
      </div>
      {!g.symbol && <p className="small">To urządzenie nie pamięta symbolu sprzed zmiany – wpisz ticker papieru z wyciągu brokera.</p>}
    </div>
  )
}

/**
 * #106 B: aktywa wyceniane kwotą zapisane pod symbolem z nazwy dostają własne identyfikatory.
 * Zmiana danych tylko za zgodą: najpierw podgląd i kopia zapasowa, potem zapis w jednej transakcji; cofnięcie jednym przyciskiem.
 */
export function AssetIdsCard({ m, onBackup }: { m: Model; onBackup: () => Promise<void> }) {
  // podgląd przelicza się po każdej zmianie stanów, operacji i ustawień
  const items = useLive(async () => { await db.tx.count(); return amountIdPreview() })
  // stan cofnięcia zależy od stanów, operacji i ustawień – odczyt wszystkich tabel wiąże go z ich zmianami
  const done = useLive(async () => { await Promise.all([db.tx.count(), db.snapshots.count(), db.meta.count()]); return amountUndoStatus() }) ?? []
  const misplaced = useLive(async () => { await db.meta.get('amountIdUndo'); return misplacedAmountOps() }) ?? []
  // #135: zielone światło daje tylko potwierdzona kopia zgodna z bieżącymi danymi; zmiana danych po eksporcie je cofa
  const saved = useLive(async () => { await Promise.all([db.tx.count(), db.accounts.count(), db.snapshots.count(), db.losses.count(), db.meta.count()]); return backupCurrent() }) ?? false
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const undoable = done.length > 0, free = done.filter(d => !d.conflicts.length), blocked = done.filter(d => d.conflicts.length)
  const ready = (items ?? []).filter(i => !i.skip)
  if (!items?.length && !undoable && !misplaced.length) return null
  const kept = (items ?? []).filter(i => i.kept.length)
  const run = async (f: () => Promise<number>, text: (n: number) => string) => { setBusy(true); setMsg(null); try { setMsg(text(await f())) } catch (e: any) { setMsg(`Nie zapisano: ${String(e?.message ?? e)}`) } setBusy(false) }
  return (
    <div className="card warn" id="aktywa-kwotowe"><h3>Aktywa wyceniane kwotą – własne identyfikatory{items?.length ? ` (${items.length})` : ''}</h3>
      {!!items?.length && <>
        <p className="small">Te aktywa (lokaty, nieruchomości) są zapisane pod symbolem utworzonym z nazwy. Taki symbol może być identyczny z tickerem papieru na innym rachunku – wtedy cena, klasyfikacja i koszt mogą się pomieszać. Po aktualizacji każde aktywo dostaje własny identyfikator niezależny od nazwy; nazwa, kwota, waluta i rachunek zostają bez zmian. Wartość portfela nie powinna się zmienić.</p>
        <div className="scroll"><table className="t small"><thead><tr><th className="l">Rachunek</th><th className="l">Nazwa</th><th className="l">Dotychczasowy symbol</th><th>Kwota</th><th className="l">Co przechodzi razem z aktywem</th></tr></thead><tbody>
          {items.map(i => <tr key={i.account + '§' + i.old}><td className="l">{m.engine.label(i.account)}</td><td className="l">{i.name}</td><td className="l">{i.old}</td>
            <td className="r">{i.value === null ? 'brak wyceny' : `${n2(i.value)} ${i.currency}`}</td><td className="l">{i.skip ? <><b>pominięte</b> – {i.skip}</> : i.moves.length ? i.moves.join(', ') : 'tylko wpis w stanie rachunku'}</td></tr>)}
        </tbody></table></div>
        {kept.map(i => <div className="small kept-ops" key={i.account + "§" + i.old}>
          <b>{m.engine.label(i.account)}</b>: pod symbolem {i.old} są też operacje – {i.skip ? <><b>pozycja pominięta</b>, nic się nie zmienia</> : <><b>zostają przy papierze</b> ({i.kept.length}), razem z kosztem, datą zakupu i ceną przypisaną do rachunku</>}:
          <ul>{i.kept.slice(0, 20).map(o => <li key={o.id}>{opText(o)}</li>)}{i.kept.length > 20 && <li>… i {i.kept.length - 20} kolejnych</li>}</ul>
        </div>)}
        <p className="small">Zmienią się: stan rachunku (bieżący i poprzedni) oraz wpis bilansu otwarcia aktywa. Ustawienia rachunku (koszt, data zakupu, cena) przechodzą tylko wtedy, gdy pod tym symbolem nie ma żadnej innej operacji. Zakupy, sprzedaże i pozostałe operacje zapisane pod tym symbolem nie są zmieniane. Wspólna tabela cen i papiery o tym samym symbolu zostają nietknięte. Starsze kopie zapasowe nadal dadzą się wczytać – po przywróceniu ta karta pojawi się ponownie.</p>
        {ready.length < items.length && <p className="small">Pozycje pominięte zostają pod dotychczasowym symbolem. Żeby je przenieść, popraw symbol operacji papieru albo usuń i utwórz ponownie bilans otwarcia rachunku.</p>}
        {ready.length > 0 && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button onClick={async () => { await onBackup() }} disabled={busy}>1. Pobierz kopię danych{saved ? ' ✓' : ''}</button>
          <button className="primary" disabled={!saved || busy} title={saved ? undefined : 'Najpierw zapisz kopię danych – potwierdzoną i zgodną z bieżącym stanem'} onClick={() => run(async () => { if (!(await backupCurrent())) throw new Error('brak potwierdzonej kopii zgodnej z bieżącymi danymi – wykonaj kopię ponownie'); return applyAmountIds(ready) }, n => `Nadano identyfikatory: ${n}.`)}>2. Nadaj identyfikatory{ready.length < items.length ? ` (${ready.length})` : ''}</button>
        </div>}
      </>}
      {!!misplaced.length && <div id="operacje-pod-aktywem">
        <p className="small"><b>Do sprawdzenia po wcześniejszym nadaniu identyfikatorów.</b> Wcześniejsza wersja przenosiła pod aktywo wszystkie operacje rachunku o tym samym symbolu, także zakup papieru. Nic nie jest przepisywane automatycznie: porównaj wykaz z kopią sprzed nadania. Przycisk przywraca symbol tylko wymienionym operacjom; aktywo, jego koszt, data zakupu i ceny zostają bez zmian.</p>
        {misplaced.map(g => <Misplaced key={g.account + '§' + g.id} g={g} m={m} busy={busy} run={run} />)}
      </div>}
      {undoable && <div className="small" id="cofniecie-identyfikatorow">
        <p className="small">Identyfikatory nadane na tym urządzeniu: {done.length}. {free.length > 0 && <><button className="small" disabled={busy} onClick={() => run(undoAmountIds, n => `Cofnięto: ${n}. Aktywa wróciły pod dotychczasowe symbole.`)}>Cofnij aktualizację{blocked.length ? ` (${free.length})` : ''}</button> </>}
          Cofnięcie przywraca tylko wpisy i ustawienia zmienione przy nadaniu; zmiany kwot i nazw zrobione po aktualizacji zostają.</p>
        {blocked.length > 0 && <><p className="small"><b>Cofnięcie wstrzymane ({blocked.length})</b> – po nadaniu zmieniono dane pod identyfikatorem, więc cofnięcie przepisałoby też późniejsze wpisy. Porównaj z kopią pobraną przed nadaniem i popraw wymienione wpisy albo przywróć tę kopię.</p>
          <ul>{blocked.map(d => <li key={d.rename.account + '§' + d.rename.to}><b>{m.engine.label(d.rename.account)}</b>, „{symLabel(d.rename.to)}” (wcześniej {d.rename.from}): {d.conflicts.join('; ')}.</li>)}</ul></>}
      </div>}
      {msg && <p className="small">{msg}</p>}
    </div>
  )
}
