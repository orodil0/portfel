/** Otwarta stara wersja próbuje doczytać plik, którego po wdrożeniu już nie ma – przeładuj raz (najwyżej co 30 s). */
export function reloadForNewVersion(): boolean {
  const last = Number(sessionStorage.getItem('reloadedForUpdate') ?? 0)
  if (Date.now() - last < 30_000) return false
  sessionStorage.setItem('reloadedForUpdate', String(Date.now()))
  location.reload()
  return true
}
