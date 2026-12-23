/** Odczyt i zapis w pamięci przeglądarki, który nie rzuca (tryb prywatny, pełna pamięć): wtedy działamy tylko w pamięci karty. */
export function readStore(kind: 'localStorage' | 'sessionStorage', key: string): string | null {
  try { return window[kind].getItem(key) } catch { return null }
}
export function writeStore(kind: 'localStorage' | 'sessionStorage', key: string, value: string) {
  try { window[kind].setItem(key, value) } catch { /* bez zapisu */ }
}
