/** Pulpit: jedna karta „Do zrobienia”. Pokazuje najpilniejszą sprawę (pierwszą z listy, która ma coś do pokazania),
 *  pozostałe chowa pod przyciskiem „+N inne”. Każda sprawa sama decyduje, czy się rysuje, więc liczymy niepuste miejsca w drzewie strony.
 *  Odnośnik do schowanej sprawy (np. „Uzupełnij ceny”) rozwija listę, zanim przeglądarka do niej przewinie. */
import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { SHOW_EVENT } from './nav'

// ostatni cel odnośnika z innego widoku: Pulpit rysuje się dopiero po przełączeniu, więc zdarzenie przychodzi przed tą kartą
let wanted: { id: string; at: number } | null = null
if (typeof window !== 'undefined') window.addEventListener(SHOW_EVENT, e => { wanted = { id: (e as CustomEvent<string>).detail, at: Date.now() } })

const KEY = 'portfel:todo'

export function Todo({ children }: { children: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const [count, setCount] = useState(0)
  // wybór „pokaż wszystkie” trzyma się do zamknięcia karty przeglądarki
  const [all, setAllState] = useState(() => sessionStorage.getItem(KEY) === 'all')
  const setAll = (v: boolean) => { sessionStorage.setItem(KEY, v ? 'all' : 'first'); setAllState(v) }
  const items = () => [...(box.current?.querySelectorAll<HTMLElement>(':scope > [data-todo-item]') ?? [])]
  const inHidden = (id: string) => { const el = document.getElementById(id); return !!el && !!box.current?.contains(el) && !!el.closest('[data-todo-item][hidden]') }
  // pierwsza niepusta sprawa zostaje, reszta chowa się, dopóki lista nie jest rozwinięta
  const arrange = () => {
    const full = items().filter(el => el.childElementCount > 0)
    full.forEach((el, i) => { el.hidden = !all && i > 0 })
    setCount(full.length)
  }
  useLayoutEffect(() => {
    arrange()
    if (!box.current) return
    const o = new MutationObserver(arrange)
    for (const el of items()) o.observe(el, { childList: true })
    return () => o.disconnect()
  })
  useLayoutEffect(() => { if (wanted && Date.now() - wanted.at < 2000 && inHidden(wanted.id)) { wanted = null; setAll(true) } })
  useEffect(() => {
    const click = (e: MouseEvent) => {
      const id = (e.target as Element).closest?.('a[href^="#"]')?.getAttribute('href')?.slice(1)
      if (id && inHidden(id)) flushSync(() => setAll(true))
    }
    const show = (e: Event) => { if (inHidden((e as CustomEvent<string>).detail)) setAll(true) }
    document.addEventListener('click', click, true); window.addEventListener(SHOW_EVENT, show)
    return () => { document.removeEventListener('click', click, true); window.removeEventListener(SHOW_EVENT, show) }
  }, [])
  return (
    <section ref={box} id="do-zrobienia" className="todo" aria-label="Do zrobienia" data-todo={count} hidden={count === 0}>
      {count > 1 && <div className="row todo-head"><h3>Do zrobienia ({count})</h3>
        <button className="small" data-todo-more aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Pokaż tylko najpilniejszą' : `+${count - 1} ${count - 1 === 1 ? 'inna' : 'inne'}`}</button></div>}
      {Children.map(children, (c, i) => <div key={i} data-todo-item>{c}</div>)}
    </section>)
}
