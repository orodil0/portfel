/** #04: zakładka w historii przeglądarki, przewinięcie pamiętane osobno dla zakładki, kotwice pod przyklejonymi paskami.
 *  06: widok jest też w adresie jako parametr `?v=` (kotwice zajmują `#`), więc odświeżenie strony i odnośnik wracają do tego samego widoku. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export const SHOW_EVENT = 'portfel:show'

/** Dolna krawędź przyklejonych pasków – tyle miejsca trzeba zostawić nad celem odnośnika. */
function stickyHeight() {
  let h = 0
  for (const el of document.querySelectorAll<HTMLElement>('.updatebar, .toolbar, .tabbar')) {
    const s = getComputedStyle(el), top = parseFloat(s.top)
    if (s.position === 'sticky' && !Number.isNaN(top)) h = Math.max(h, top + el.offsetHeight)
  }
  return h
}

/** Parametr adresu z nazwą widoku; widok startowy nie ma parametru. */
export const VIEW_PARAM = 'v'
const viewUrl = (t: string, initial: string) => {
  const q = new URLSearchParams(location.search)
  if (t === initial) q.delete(VIEW_PARAM); else q.set(VIEW_PARAM, t)
  const s = q.toString()
  return location.pathname + (s ? '?' + s : '')
}

export function useTabHistory<T extends string>(initial: T, tabs: readonly T[]): [T, (t: T) => void] {
  const [tab, setTab] = useState<T>(() => { const v = new URLSearchParams(location.search).get(VIEW_PARAM) as T | null; return v && tabs.includes(v) ? v : initial })
  const current = useRef(tab), seen = useRef(new Map<T, number>())
  useEffect(() => {
    history.replaceState({ tab: current.current }, '')
    const pop = (e: PopStateEvent) => { const t = (e.state as { tab?: T } | null)?.tab; if (t && tabs.includes(t)) setTab(t) }
    const scroll = () => seen.current.set(current.current, window.scrollY)
    // kotwica: margines liczony w chwili kliknięcia; brak celu (np. ukryta sekcja) obsługuje widok, który słucha zdarzenia
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[href^="#"]'), id = a?.getAttribute('href')?.slice(1)
      if (!id) return
      document.documentElement.style.setProperty('--sticky-h', `${stickyHeight() + 8}px`)
      if (!document.getElementById(id)) { e.preventDefault(); window.dispatchEvent(new CustomEvent(SHOW_EVENT, { detail: id })) }
    }
    window.addEventListener('popstate', pop); window.addEventListener('scroll', scroll, { passive: true }); document.addEventListener('click', click, true)
    return () => { window.removeEventListener('popstate', pop); window.removeEventListener('scroll', scroll); document.removeEventListener('click', click, true) }
  }, [])
  useLayoutEffect(() => {
    if (current.current === tab) return
    current.current = tab
    const y = seen.current.get(tab) ?? 0
    window.scrollTo(0, y)
    const frame = requestAnimationFrame(() => window.scrollTo(0, y))
    return () => cancelAnimationFrame(frame)
  }, [tab])
  const go = useCallback((t: T) => {
    if (t === current.current) return
    seen.current.set(current.current, window.scrollY)
    history.pushState({ tab: t }, '', viewUrl(t, initial))
    setTab(t)
  }, [])
  return [tab, go]
}
