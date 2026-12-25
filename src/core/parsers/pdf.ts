/** Składa tekst strony z pozycji elementów pdf.js (grupowanie po współrzędnej Y). */
export function linesFromItems(items: { str: string; transform: number[] }[]): string {
  const rows = new Map<number, { x: number; s: string }[]>()
  for (const it of items) {
    if (!it.str.trim()) continue
    const y = Math.round(it.transform[5])
    const key = [...rows.keys()].find(k => Math.abs(k - y) <= 2) ?? y
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key)!.push({ x: it.transform[4], s: it.str.trim() })
  }
  return [...rows.entries()].sort((a, b) => b[0] - a[0])
    .map(([, r]) => r.sort((a, b) => a.x - b.x).map(c => c.s).join(' ')).join('\n')
}
