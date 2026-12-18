/** Notowania: data ostatniego udanego odświeżenia i ręczne odświeżenie (#32, wariant B). */
import { useEffect, useRef, useState } from 'react'
import { getMeta } from '../db'
import { useLive } from '../model'
import { QUOTES_KEY, QUOTES_PENDING, QUOTES_RECHECK_MS, checkNewQuotes, quotesDue, refreshQuotes, syncPrices, type QuotesRefresh } from '../feedData'
import type { FeedIndex } from '../core/sources/feed'

/** Automatyczne momenty odświeżenia: start aplikacji, nowe symbole po zmianie danych, powrót do karty i co 30 minut w otwartej aplikacji (plik notowań powstaje po zamknięciu każdego rynku). */
export function useQuotes(symbols: string[] | null) {
  const started = useRef(false)
  const latest = useRef<string[]>([])
  const checked = useRef<string | null>(null)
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
      // w otwartej aplikacji tylko sprawdzamy, czy jest nowszy zestaw – wczytuje go użytkownik przyciskiem (liczby nie zmieniają się same)
      const last = await getMeta<string | null>(QUOTES_KEY, null)
      if (!last) { refreshQuotes(latest.current).catch(() => {}); return }
      if (quotesDue(checked.current ?? last)) { checked.current = new Date().toISOString(); checkNewQuotes().catch(() => {}) }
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
  const data = useLive(() => getMeta<FeedIndex | null>('feedIndex', null).then(i => i?.updated ?? null))
  const q = useLive(() => getMeta<FeedIndex | null>('feedIndex', null).then(i => i?.quality ?? null))
  const partial = !!q && (q.gpw !== 'ok' || (q.extraTotal !== undefined && (q.extraFresh ?? 0) < q.extraTotal))
  const pending = useLive(() => getMeta<string | null>(QUOTES_PENDING, null))
  return (
    <p className={'small quotes-status ' + (pending ? 'pending' : 'muted')}>
      {pending ? <><b>Są nowsze dane rynkowe</b> (z {when(pending)}; wczytane: z {data ? when(data) : '—'}).{' '}</>
        : <>Dane rynkowe z {data ? when(data) : '—'}{last && <> · sprawdzone {when(last)}</>}.{' '}</>}
      {partial && q && <span className="warn" title="Stan źródeł w chwili budowania zestawu. Daty kursów poszczególnych walorów są w tabeli pozycji.">⚠ zestaw częściowy – archiwum GPW: {q.gpw}{q.gpwLast ? ` (kursy do ${q.gpwLast})` : ' (bez nowych kursów)'}{q.extraTotal !== undefined && <>; pozostałe źródła: odświeżono {q.extraFresh ?? 0} z {q.extraTotal} serii{q.extraLast ? ` (kursy do ${q.extraLast})` : ''}</>}.{' '}</span>}
      <button className={pending ? 'primary' : ''} onClick={run} disabled={busy}>{busy ? 'Odświeżam…' : 'Odśwież dane rynkowe'}</button>
      {res && !busy && (res.ok
        ? <span> {res.updated ? `Zaktualizowano ceny: ${res.updated}.` : 'Ceny są aktualne.'}</span>
        : <span className="warn"> ⚠ Nie udało się pobrać notowań{res.failed ? ` (${res.failed} instr.)` : ''} – widzisz ostatnie zapisane ceny. Spróbuj ponownie później.</span>)}
    </p>
  )
}
