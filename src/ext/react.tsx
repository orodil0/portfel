/** Spięcie modułu dodatkowego z widokami aplikacji: jeden haczyk w App i sloty w widokach. Bez modułu sloty niczego nie rysują. */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { db, getMeta } from '../db'
import { loadPriceIndex } from '../ui/propertyIndex'
import { loadRates } from '../ui/wealthRates'
import { seriesFor } from '../feedData'
import type { Model } from '../model'
import type { SlotName } from './api-v1'
import type { PriceIndex } from './host'
import { API_VERSION, DEV_KEY, createRuntime } from './runtime'

let priceIndex: Promise<PriceIndex | null> | null = null
/** Majątek poza rachunkami: wpisy, kursy ich walut i (tylko gdy są nieruchomości) plik cen mieszkań, pobierany raz na sesję. */
async function readWealth() {
  const items = await db.wealth.toArray()
  const rates = await loadRates(items.flatMap(w => ('currency' in w ? [w.currency] : [])))
  let index: PriceIndex | null = null
  if (items.some(w => w.kind === 'property')) { index = await (priceIndex ??= loadPriceIndex()); if (!index) priceIndex = null }
  return { items, rates, index }
}

const runtime = createRuntime({
  setting: getMeta,
  series: seriesFor,
  price: async symbol => (await db.prices.get(symbol)) ?? null,
  wealth: readWealth,
  devSwitch: () => { try { return localStorage.getItem(DEV_KEY) } catch { return null } },
  base: () => location.href,
  load: url => import(/* @vite-ignore */ url),
})

const useExt = () => useSyncExternalStore(runtime.subscribe, runtime.getState)

/** W App: przekazuje modułowi każde nowe przeliczenie i obsługuje prośbę o otwarcie jego widoku. */
export function useExtHost(model: Model | null, openView: () => void) {
  useEffect(() => { if (model) runtime.setModel(model) }, [model])
  const open = useRef(openView)
  open.current = openView
  useEffect(() => runtime.onOpenView(() => open.current()), [])
  // majątek poza rachunkami nie wchodzi do modelu – działający moduł dostaje osobne powiadomienie o jego zmianie
  const ready = useExt().status === 'ready'
  useEffect(() => {
    if (!ready) return
    let first = true
    const sub = liveQuery(() => db.wealth.toArray()).subscribe({ next: () => { if (first) first = false; else runtime.notify() }, error: () => {} })
    return () => sub.unsubscribe()
  }, [ready])
}

/**
 * Miejsce na widok modułu. Wyjątek przy montowaniu albo sprzątaniu wyłącza moduł z komunikatem – reszta aplikacji działa dalej.
 * `scope` – zakres pulpitu przekazywany modułowi; po jego zmianie slot jest montowany od nowa.
 */
export function ExtSlot({ name, scope = '*' }: { name: SlotName; scope?: string }) {
  const st = useExt()
  const box = useRef<HTMLDivElement>(null)
  const mount = st.status === 'ready' ? st.instance.slots[name] : undefined
  useEffect(() => {
    const el = box.current
    if (!mount || !el) return
    let clean: (() => void) | void
    try { clean = mount(el, { scope }) } catch (e) { runtime.fail(e); return }
    // po prośbie modułu o otwarcie widoku: przewinięcie po tym, jak zakładka ustawi własną pozycję strony
    let frame = 0
    if (name === 'moreView' && runtime.takeViewRequest()) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'center' })) })
    return () => { cancelAnimationFrame(frame); try { if (typeof clean === 'function') clean() } catch (e) { runtime.fail(e) } finally { el.replaceChildren() } }
  }, [mount, scope, name])
  if (st.status === 'failed') return (
    <div className="card warn small" role="status" data-ext-notice="failed"><b>{st.name ? `Moduł „${st.name}” został wyłączony z powodu błędu.` : 'Moduł dodatkowy został wyłączony z powodu błędu.'}</b>{' '}
      Pozostałe funkcje aplikacji działają normalnie, a Twoje dane są nienaruszone. Po odświeżeniu strony moduł spróbuje uruchomić się ponownie.
      <div className="muted">Szczegóły: {st.message}</div></div>
  )
  if (st.status === 'incompatible' && name === 'moreView') return (
    <div className="card warn small" role="status" data-ext-notice="incompatible"><b>Zaktualizuj moduł „{st.name}”.</b>{' '}
      Ta wersja modułu wymaga interfejsu aplikacji {st.requires}, a aplikacja udostępnia wersję {API_VERSION}. Do czasu aktualizacji moduł jest wyłączony; pozostałe funkcje działają normalnie.</div>
  )
  if (!mount) return null
  return <div className="card" data-ext-slot={name} ref={box} />
}
