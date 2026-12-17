/** Notowania: data ostatniego udanego odświeżenia i ręczne odświeżenie (#32, wariant B). */
import { useEffect, useRef, useState } from 'react'
import { getMeta } from '../db'
import { useLive } from '../model'
import { QUOTES_KEY, QUOTES_RECHECK_MS, quotesDue, refreshQuotes, syncPrices, type QuotesRefresh } from '../feedData'

/** Automatyczne momenty odświeżenia: start aplikacji, nowe symbole po zmianie danych, powrót do karty i co 30 minut w otwartej aplikacji (plik notowań powstaje po zamknięciu każdego rynku). */
export function useQuotes(symbols: string[] | null) {
  const started = useRef(false)
  const latest = useRef<string[]>([])
  const key = symbols ? [...symbols].sort().join('|') : null
  useEffect(() => {
    if (!symbols) return
    latest.current = symbols
    if (!started.current) { started.current = true; refreshQuotes(symbols).catch(() => {}) }
    else syncPrices(symbols).catch(() => {}) // nowy symbol (import, ręczna pozycja) dostaje cenę od razu
  }, [key])
  useEffect(() => {
    const back = async () => {
      if (document.visibilityState !== 'visible' || !started.current) return
      if (quotesDue(await getMeta<string | null>(QUOTES_KEY, null))) refreshQuotes(latest.current).catch(() => {})
    }
    document.addEventListener('visibilitychange', back)
    const timer = setInterval(back, QUOTES_RECHECK_MS)
    return () => { document.removeEventListener('visibilitychange', back); clearInterval(timer) }
  }, [])
}

export function QuotesStatus({ symbols }: { symbols: string[] }) {
  const last = useLive(() => getMeta<string | null>(QUOTES_KEY, null))
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<QuotesRefresh | null>(null)
  const when = (iso: string) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const run = async () => { setBusy(true); try { setRes(await refreshQuotes(symbols, true)) } finally { setBusy(false) } }
  return (
    <p className="small muted quotes-status">
      Notowania: {last ? <>ostatnie udane odświeżenie {when(last)}</> : 'jeszcze nie odświeżone'}{' '}
      <button onClick={run} disabled={busy}>{busy ? 'Odświeżam…' : 'Odśwież notowania'}</button>
      {res && !busy && (res.ok
        ? <span> {res.updated ? `Zaktualizowano ceny: ${res.updated}.` : 'Ceny są aktualne.'}</span>
        : <span className="warn"> ⚠ Nie udało się pobrać notowań{res.failed ? ` (${res.failed} instr.)` : ''} – widzisz ostatnie zapisane ceny. Spróbuj ponownie później.</span>)}
    </p>
  )
}
