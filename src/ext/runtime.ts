/**
 * Ładowanie i stan modułu dodatkowego. Aplikacja nie importuje kodu modułu: plik modułu jest wskazywany adresem i ładowany
 * dopiero w działającej aplikacji. Bez wskazanego modułu ten plik niczego nie pobiera, nie otwiera żadnej bazy i nie zmienia widoków.
 *
 * Na tym etapie moduł włącza wyłącznie przełącznik deweloperski (wpis `portfel:ext:dev` w localStorage z adresem pliku modułu
 * z tej samej domeny). Sprawdzanie licencji i pobieranie modułu po zakupie to osobny etap.
 */
import type { Model } from '../model'
import type { ExtInstance, ExtManifest, ExtModule, HostApi } from './api-v1'
import { createHost, type HostDeps } from './host'
import { satisfies } from './semver'
import { moduleStorage } from './storage'
import { API_VERSION, SUPPORTED_VERSIONS } from './version'

export const DEV_KEY = 'portfel:ext:dev'

export type ExtState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'ready'; manifest: ExtManifest; instance: ExtInstance }
  /** Moduł wymaga innej wersji interfejsu niż ma aplikacja. */
  | { status: 'incompatible'; name: string; requires: string }
  /** Moduł wyłączony po błędzie – aplikacja działa dalej bez niego. */
  | { status: 'failed'; name: string | null; message: string }

/** Adres pliku modułu z przełącznika deweloperskiego: tylko ta sama domena (obcy adres jest pomijany). null = brak modułu. */
export function devModuleUrl(raw: string | null, base: string): string | null {
  const v = raw?.trim()
  if (!v) return null
  try { const u = new URL(v, base); return u.origin === new URL(base).origin ? u.href : null } catch { return null }
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Sprawdza kształt pliku modułu; zwraca opis problemu albo null. */
export function moduleProblem(mod: unknown): string | null {
  const m = mod as Partial<ExtModule> | null
  if (!m || typeof m !== 'object') return 'plik nie eksportuje modułu'
  const f = m.manifest as Partial<ExtManifest> | undefined
  if (!f || typeof f !== 'object') return 'brak opisu modułu (manifest)'
  if (typeof f.id !== 'string' || !ID.test(f.id)) return 'niepoprawny identyfikator modułu'
  for (const k of ['name', 'version', 'requires'] as const) if (typeof f[k] !== 'string' || !f[k]) return `brak pola „${k}” w opisie modułu`
  if (typeof m.activate !== 'function') return 'moduł nie ma funkcji activate'
  return null
}
/** Czy któraś ze wspieranych wersji interfejsu spełnia wymaganie modułu. */
export const compatible = (requires: string) => SUPPORTED_VERSIONS.some(v => satisfies(v, requires))

export interface RuntimeDeps extends Pick<HostDeps, 'setting' | 'series' | 'price' | 'wealth'> {
  /** Wartość przełącznika deweloperskiego. */
  devSwitch(): string | null
  /** Adres strony – podstawa adresów względnych i kontrola domeny. */
  base(): string
  /** Ładuje plik modułu spod adresu. */
  load(url: string): Promise<unknown>
}

export function createRuntime(deps: RuntimeDeps) {
  let state: ExtState = { status: 'off' }
  let model: Model | null = null
  let started = false
  let wantView = false
  const stateListeners = new Set<() => void>(), changeListeners = new Set<() => void>(), viewListeners = new Set<() => void>()
  const set = (s: ExtState) => { state = s; for (const l of [...stateListeners]) l() }
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'nieznany błąd'

  /** Wyłącza moduł po błędzie. Aplikacja działa dalej; komunikat pokazują sloty. */
  function fail(e: unknown) {
    if (state.status === 'failed') return
    const prev = state
    changeListeners.clear()
    set({ status: 'failed', name: prev.status === 'ready' ? prev.manifest.name : prev.status === 'incompatible' ? prev.name : null, message: text(e) })
    if (prev.status === 'ready') try { prev.instance.dispose?.() } catch { /* moduł już jest wyłączony */ }
    console.error('Moduł dodatkowy wyłączony po błędzie:', e)
  }

  function notify() {
    if (state.status !== 'ready') return
    for (const l of [...changeListeners]) { try { l() } catch (e) { fail(e); return } }
  }

  async function start() {
    const url = devModuleUrl(deps.devSwitch(), deps.base())
    if (!url) return
    set({ status: 'loading' })
    try {
      const file = await deps.load(url) as { default?: unknown }
      const mod = file?.default, problem = moduleProblem(mod)
      if (problem) throw new Error(`Nie udało się wczytać modułu: ${problem}.`)
      const { manifest, activate } = mod as ExtModule
      if (!compatible(manifest.requires)) { set({ status: 'incompatible', name: manifest.name, requires: manifest.requires }); return }
      const host: HostApi = createHost({
        model: () => model!, setting: deps.setting, series: deps.series, price: deps.price, wealth: deps.wealth, storage: moduleStorage(manifest.id),
        onChange: l => { changeListeners.add(l); return () => { changeListeners.delete(l) } },
        openView: () => { wantView = true; for (const l of [...viewListeners]) l() },
      })
      const instance = await activate.call(mod, host)
      if (!instance || typeof instance !== 'object' || typeof instance.slots !== 'object' || instance.slots === null) throw new Error('Moduł nie zwrócił swoich widoków.')
      set({ status: 'ready', manifest: { id: manifest.id, name: manifest.name, version: manifest.version, requires: manifest.requires }, instance })
    } catch (e) { fail(e) }
  }

  return {
    getState: () => state,
    subscribe(l: () => void) { stateListeners.add(l); return () => { stateListeners.delete(l) } },
    /** Nowe przeliczenie aplikacji: pierwsze uruchamia moduł (jeśli jest wskazany), kolejne powiadamiają go o zmianie. */
    setModel(m: Model) {
      model = m
      if (!started) { started = true; void start(); return }
      notify()
    },
    /** Zmiana danych poza modelem (majątek poza rachunkami): moduł dostaje to samo powiadomienie co po przeliczeniu. */
    notify,
    fail,
    /** Nasłuch prośby modułu o otwarcie jego widoku. */
    onOpenView(l: () => void) { viewListeners.add(l); return () => { viewListeners.delete(l) } },
    /** Czy widok modułu ma zostać przewinięty na ekran (jednorazowo po `openView`). */
    takeViewRequest() { const w = wantView; wantView = false; return w },
  }
}
export type Runtime = ReturnType<typeof createRuntime>
export { API_VERSION }
