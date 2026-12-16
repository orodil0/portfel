/** Otwarta stara wersja próbuje doczytać plik, którego po wdrożeniu już nie ma – przeładuj raz (najwyżej co 30 s). */
export function reloadForNewVersion(): boolean {
  const last = Number(sessionStorage.getItem('reloadedForUpdate') ?? 0)
  if (Date.now() - last < 30_000) return false
  sessionStorage.setItem('reloadedForUpdate', String(Date.now()))
  location.reload()
  return true
}

declare const __BUILD__: string
/** Identyfikator wczytanej wersji interfejsu (skrót commitu i czas budowania). */
export const BUILD: string = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev'

/** Wersja opublikowana na serwerze (plik version.json obok aplikacji, zawsze z sieci). null – brak sieci albo wersja deweloperska. */
export async function publishedBuild(fetcher: typeof fetch = fetch, base = import.meta.env.BASE_URL): Promise<string | null> {
  try {
    const r = await fetcher(`${base}version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!r.ok) return null
    const v = (await r.json())?.build
    return typeof v === 'string' ? v : null
  } catch { return null }
}

/**
 * „Przeładuj interfejs”: pobiera świeże pliki aplikacji i wczytuje stronę od nowa.
 * Usuwa tylko pamięć plików interfejsu (Cache Storage) – dane portfela w IndexedDB zostają nietknięte.
 * Bez sieci nie czyścimy pamięci plików, żeby aplikacja dalej działała offline.
 */
export async function reloadInterface() {
  try {
    if (navigator.onLine !== false) {
      const regs = await navigator.serviceWorker?.getRegistrations?.() ?? []
      await Promise.all(regs.map(r => r.update().catch(() => {})))
      for (const r of regs) r.waiting?.postMessage({ type: 'SKIP_WAITING' })
      if ('caches' in window) await Promise.all((await caches.keys()).map(k => caches.delete(k)))
    }
  } catch { /* i tak przeładuj */ }
  location.reload()
}
