/**
 * Bieżące kursy NBP dla walut oszczędności. Osobno od modelu portfela: majątek poza rachunkami nie wpływa na przeliczenie
 * inwestycji, więc kursy są tu tylko czytane z pamięci modelu i w razie potrzeby dociągane na czas sesji (bez zapisu do bazy).
 */
import { useEffect, useState } from 'react'
import { FX, type FxCache } from '../core/fx'
import { getMeta } from '../db'
import { localDay } from '../core/day'

export type Rates = Record<string, number | null>
const session = new Map<string, number>()

export async function loadRates(currencies: string[], today = localDay()): Promise<Rates> {
  const out: Rates = {}
  const need = [...new Set(currencies.map(c => c.toUpperCase()))].filter(c => c !== 'PLN')
  if (!need.length) return out
  const [cache, fallback] = await Promise.all([getMeta<FxCache>('fx', {}), getMeta<Record<string, number>>('fxFallback', {})])
  for (const c of need) {
    const key = `${c} ${today}`
    if (session.has(key)) { out[c] = session.get(key)!; continue }
    // kopia serii jednej waluty: dociągnięte kursy nie trafiają do pamięci, którą zapisuje model
    const own: FxCache = { [c]: { ...cache[c] } }
    if (cache['@' + c]) own['@' + c] = { ...cache['@' + c] }
    const fx = new FX(own, fallback)
    try {
      await fx.ensure(c, today, today, today)
      const r = fx.lookup(c, today, false)
      out[c] = r.rate
      if (r.source === 'nbp') session.set(key, r.rate)
    } catch { out[c] = null }
  }
  return out
}

/** Kursy do złotego dla podanych walut; `undefined` w trakcie pobierania, `null` przy walucie = brak kursu. */
export function useRates(currencies: string[]): Rates | undefined {
  const key = [...new Set(currencies)].sort().join(',')
  const [rates, setRates] = useState<Rates>()
  useEffect(() => {
    let live = true
    loadRates(key ? key.split(',') : []).then(r => { if (live) setRates(r) }).catch(() => { if (live) setRates(Object.fromEntries(key.split(',').map(c => [c, null]))) })
    return () => { live = false }
  }, [key])
  return rates
}
