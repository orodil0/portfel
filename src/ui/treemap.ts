/**
 * Squarified treemap (Bruls i in.): prostokąty o polu proporcjonalnym do wartości, możliwie bliskie kwadratom. Wynik w % kontenera.
 * `last` – indeks pola układanego na końcu bez względu na wartość (kafelek zbiorczy „Pozostałe”): trafia w prawy dolny róg.
 */
export interface Rect { x: number; y: number; w: number; h: number }
export function squarify(values: number[], W = 100, H = 100, last?: number): Rect[] {
  const idx = values.map((v, i) => [Math.max(0, v), i] as const).filter(([v]) => v > 0).sort((a, b) => (a[1] === last ? 1 : 0) - (b[1] === last ? 1 : 0) || b[0] - a[0])
  const total = idx.reduce((s, [v]) => s + v, 0)
  const out: Rect[] = values.map(() => ({ x: 0, y: 0, w: 0, h: 0 }))
  if (!total) return out
  let x = 0, y = 0, w = W, h = H
  const scale = (W * H) / total
  let row: (readonly [number, number])[] = []
  const worst = (r: typeof row, side: number) => {
    const s = r.reduce((a, [v]) => a + v * scale, 0)
    if (!s) return Infinity
    return Math.max(...r.map(([v]) => { const a = v * scale; return Math.max((side * side * a) / (s * s), (s * s) / (side * side * a)) }))
  }
  const layout = (r: typeof row) => {
    const s = r.reduce((a, [v]) => a + v * scale, 0)
    if (w >= h) { const cw = s / h; let cy = y; for (const [v, i] of r) { const ch = (v * scale) / cw; out[i] = { x, y: cy, w: cw, h: ch }; cy += ch } x += cw; w -= cw }
    else { const rh = s / w; let cx = x; for (const [v, i] of r) { const cw = (v * scale) / rh; out[i] = { x: cx, y, w: cw, h: rh }; cx += cw } y += rh; h -= rh }
  }
  for (const it of idx) {
    const side = Math.min(w, h)
    if (!row.length || worst([...row, it], side) <= worst(row, side)) row.push(it)
    else { layout(row); row = [it] }
  }
  if (row.length) layout(row)
  return out
}
