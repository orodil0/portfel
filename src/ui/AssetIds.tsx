import { useState } from 'react'
import { db, getMeta } from '../db'
import { amountIdPreview, applyAmountIds, undoAmountIds, useLive, type Model } from '../model'
import { canUndoIds, type AssetRename } from '../core/assetId'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * #106 B: aktywa wyceniane kwotą zapisane pod symbolem z nazwy dostają własne identyfikatory.
 * Zmiana danych tylko za zgodą: najpierw podgląd i kopia zapasowa, potem zapis w jednej transakcji; cofnięcie jednym przyciskiem.
 */
export function AssetIdsCard({ m, onBackup }: { m: Model; onBackup: () => Promise<void> }) {
  // podgląd przelicza się po każdej zmianie stanów, operacji i ustawień
  const items = useLive(async () => { await db.tx.count(); return amountIdPreview() })
  const done = useLive(() => getMeta<AssetRename[]>('amountIdUndo', [])) ?? []
  const snaps = useLive(() => db.snapshots.toArray()) ?? []
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const undoable = canUndoIds(snaps, done)
  if (!items?.length && !undoable) return null
  const run = async (f: () => Promise<number>, text: (n: number) => string) => { setBusy(true); setMsg(null); try { setMsg(text(await f())) } catch (e: any) { setMsg(`Nie zapisano: ${String(e?.message ?? e)}`) } setBusy(false) }
  return (
    <div className="card warn" id="aktywa-kwotowe"><h3>Aktywa wyceniane kwotą – własne identyfikatory{items?.length ? ` (${items.length})` : ''}</h3>
      {!!items?.length && <>
        <p className="small">Te aktywa (lokaty, nieruchomości) są zapisane pod symbolem utworzonym z nazwy. Taki symbol może być identyczny z tickerem papieru na innym rachunku – wtedy cena, klasyfikacja i koszt mogą się pomieszać. Po aktualizacji każde aktywo dostaje własny identyfikator niezależny od nazwy; nazwa, kwota, waluta i rachunek zostają bez zmian. Wartość portfela nie powinna się zmienić.</p>
        <div className="scroll"><table className="t small"><thead><tr><th className="l">Rachunek</th><th className="l">Nazwa</th><th className="l">Dotychczasowy symbol</th><th>Kwota</th><th className="l">Co przechodzi razem z aktywem</th></tr></thead><tbody>
          {items.map(i => <tr key={i.account + '§' + i.old}><td className="l">{m.engine.label(i.account)}</td><td className="l">{i.name}</td><td className="l">{i.old}</td>
            <td className="r">{i.value === null ? 'brak wyceny' : `${n2(i.value)} ${i.currency}`}</td><td className="l">{i.moves.length ? i.moves.join(', ') : 'tylko wpis w stanie rachunku'}</td></tr>)}
        </tbody></table></div>
        <p className="small">Zmienią się: stan rachunku (bieżący i poprzedni), ustawienia przypisane do aktywa i jego operacje na tym rachunku. Wspólna tabela cen i papiery o tym samym symbolu zostają nietknięte. Starsze kopie zapasowe nadal dadzą się wczytać – po przywróceniu ta karta pojawi się ponownie.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button onClick={async () => { await onBackup(); setSaved(true) }} disabled={busy}>1. Pobierz kopię danych</button>
          <button className="primary" disabled={!saved || busy} title={saved ? undefined : 'Najpierw pobierz kopię danych'} onClick={() => run(() => applyAmountIds(items), n => `Nadano identyfikatory: ${n}.`)}>2. Nadaj identyfikatory</button>
        </div>
      </>}
      {undoable && <p className="small">Identyfikatory nadane na tym urządzeniu: {done.length}. <button className="small" disabled={busy} onClick={() => run(undoAmountIds, n => `Cofnięto: ${n}. Aktywa wróciły pod dotychczasowe symbole.`)}>Cofnij aktualizację</button> Cofnięcie przywraca dotychczasowe symbole i przypisane do nich ustawienia; zmiany kwot i nazw zrobione po aktualizacji zostają.</p>}
      {msg && <p className="small">{msg}</p>}
    </div>
  )
}
