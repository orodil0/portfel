/** Kwartalne ceny mieszkań NBP z pliku budowanego przez GitHub Actions (ta sama domena co aplikacja, jak plik notowań). */
import { useEffect, useState } from 'react'
import { indexProblems, type PriceIndex } from '../core/property'

const base = () => (import.meta as any).env?.BASE_URL ?? '/'
let cached: Promise<PriceIndex | null> | null = null

/** Plik cen albo null, gdy go nie ma, sieć jest niedostępna albo odpowiedź nie jest poprawnym plikiem. */
export function loadPriceIndex(fetcher: typeof fetch = fetch, root = base()): Promise<PriceIndex | null> {
  return fetcher(`${root}data/nieruchomosci.json`).then(async r => {
    if (!r.ok) return null
    const j = JSON.parse(await r.text())
    return indexProblems(j).length ? null : j as PriceIndex
  }).catch(() => null)
}
/** `undefined` w trakcie pobierania, `null` gdy danych nie ma. Pobierany raz na sesję i tylko wtedy, gdy są nieruchomości. */
export function usePriceIndex(needed: boolean): PriceIndex | null | undefined {
  const [ix, setIx] = useState<PriceIndex | null>()
  useEffect(() => {
    if (!needed) return
    let live = true
    ;(cached ??= loadPriceIndex()).then(v => { if (live) setIx(v); if (!v) cached = null })
    return () => { live = false }
  }, [needed])
  return ix
}
