/** Plan po audycie 17a: podpisy osi wykresu mają stałą wielkość od 320 do 1440 px i nie nachodzą na siebie. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const month = (i: number) => new Date(Date.UTC(2025, i, 5)).toISOString().slice(0, 10)
const DATA = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-02', 'DEPOSIT', { amount: 50000 }), ...Array.from({ length: 20 }, (_, i) => tx('Test|1', month(i), 'DEPOSIT', { amount: 500 })), tx('Test|1', '2025-02-10', 'BUY', { symbol: 'ABC.PL', quantity: 100, price: 100 })],
  prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
}

for (const width of [320, 390, 768, 1440]) test(`${width} px: podpisy osi 11–14 px i bez nakładania`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 })
  await start(page, DATA)
  await tab(page, /Portfel/)
  const chart = page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) }).locator('svg')
  await expect(chart).toBeVisible()
  const read = () => chart.evaluate(svg => {
    const scale = svg.getBoundingClientRect().width / (svg as SVGSVGElement).viewBox.baseVal.width
    const boxes = [...svg.querySelectorAll('text.ax')].map(t => { const r = t.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom, h: parseFloat(getComputedStyle(t).fontSize) * scale, t: t.textContent } })
    return { scale, boxes, height: svg.getBoundingClientRect().height }
  })
  await expect.poll(async () => Math.abs((await read()).scale - 1)).toBeLessThan(0.02)
  const { boxes, height } = await read()
  expect(height).toBeGreaterThanOrEqual(179); expect(height).toBeLessThanOrEqual(321)
  for (const b of boxes) expect(b.h).toBeGreaterThanOrEqual(11), expect(b.h).toBeLessThanOrEqual(14)
  const overlaps = boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1).map(b => `${a.t} / ${b.t}`))
  expect(overlaps).toEqual([])
  // przyciski okresu nie rozciągają się do wysokości pola „od”
  const max = page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) }).getByRole('button', { name: 'Max' })
  expect((await max.boundingBox())!.height).toBeLessThanOrEqual(46)
})
