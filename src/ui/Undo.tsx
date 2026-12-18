import { useEffect, useState, useSyncExternalStore } from 'react'

/** A08: usunięcie pojedynczego wpisu można cofnąć przez kilka sekund – zamiast pytania „czy na pewno” przy każdym usunięciu. */
export const UNDO_MS = 8000
interface Pending { id: number; label: string; restore: () => Promise<unknown> }
let current: Pending | null = null, seq = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

/** Pokazuje pasek „Usunięto … · Cofnij”. Nowe usunięcie zastępuje poprzednie (cofnąć da się tylko ostatnie). */
export function offerUndo(label: string, restore: () => Promise<unknown>) { current = { id: ++seq, label, restore }; emit() }
export function dismissUndo(id?: number) { if (current && (id === undefined || current.id === id)) { current = null; emit() } }
export const pendingUndo = () => current

export function UndoBar() {
  const p = useSyncExternalStore(subscribe, pendingUndo, pendingUndo)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!p) return
    setErr(null)
    const t = setTimeout(() => dismissUndo(p.id), UNDO_MS)
    return () => clearTimeout(t)
  }, [p])
  if (!p) return null
  const undo = async () => { try { await p.restore(); dismissUndo(p.id) } catch (e: any) { setErr(String(e?.message ?? e)) } }
  return (
    <div className="undobar" role="status" aria-live="polite">
      <span>{err ? `Nie udało się cofnąć: ${err}` : p.label}</span>
      <button onClick={undo}>Cofnij</button>
    </div>
  )
}
