import { useSyncExternalStore } from 'react'

/** 17b: od tej szerokości okna lista i szczegóły stoją obok siebie (Pozycje), a filtry historii obok listy. */
export const WIDE_QUERY = '(min-width: 1024px)'

/** Czy okno jest szerokie; reaguje na zmianę szerokości i obrót bez odmontowania widoku. */
export function useWide(): boolean {
  return useSyncExternalStore(
    cb => { const m = window.matchMedia(WIDE_QUERY); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb) },
    () => window.matchMedia(WIDE_QUERY).matches,
  )
}
