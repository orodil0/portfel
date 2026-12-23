/** Minimalne porównanie wersji interfejsu: „1.2.3” wobec zakresu „^1.2”, „1.2.3” albo kilku zakresów połączonych „||”. */
export type Version = [number, number, number]

export function parseVersion(v: string): Version | null {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(v.trim())
  return m ? [+m[1], +(m[2] ?? 0), +(m[3] ?? 0)] : null
}

const cmp = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

function one(version: Version, range: string): boolean {
  const caret = range.startsWith('^'), min = parseVersion(caret ? range.slice(1) : range)
  if (!min) return false
  if (!caret) return cmp(version, min) === 0
  if (cmp(version, min) < 0) return false
  // ^1.2 = od 1.2.0, ta sama wersja główna; ^0.3 = ta sama wersja podrzędna (przed 1.0 każda podrzędna może łamać zgodność)
  return min[0] > 0 ? version[0] === min[0] : version[0] === 0 && version[1] === min[1]
}

/** Czy wersja interfejsu spełnia wymaganie modułu. Niezrozumiały zapis = nie spełnia. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version)
  if (!v || typeof range !== 'string') return false
  return range.split('||').map(r => r.trim()).some(r => r !== '' && one(v, r))
}
