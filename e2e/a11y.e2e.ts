/** Plan po audycie 08 + A10: kontrast przycisku głównego i odnośników, fokus z klawiatury, cele dotyku 44 px. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const DATA = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100 }), tx('Test|1', '2026-01-15', 'DIVIDEND', { symbol: 'ABC.PL', amount: 20 })],
  prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
}

/** Kontrast WCAG tekstu elementu do jego pierwszego nieprzezroczystego tła. */
const contrast = (page: Page, sel: string) => page.locator(sel).first().evaluate(el => {
  const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number)
  const lum = (c: number[]) => { const [r, g, b] = c.slice(0, 3).map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  let n: Element | null = el, bg = [255, 255, 255]
  while (n) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length && (c[3] ?? 1) > 0.9) { bg = c; break } n = n.parentElement }
  const a = lum(rgb(getComputedStyle(el).color)), b = lum(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
})

for (const scheme of ['light', 'dark'] as const) test(`${scheme}: przycisk główny, aktywna zakładka i przełącznik mają kontrast ≥ 4,5:1`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme })
  await start(page, DATA)
  await tab(page, /Transakcje/)
  expect(await contrast(page, 'button.primary')).toBeGreaterThanOrEqual(4.5)
  expect(await contrast(page, '.tabbar button.on')).toBeGreaterThanOrEqual(4.5)
  await tab(page, /Portfel/)
  expect(await contrast(page, '.seg button.on')).toBeGreaterThanOrEqual(4.5)
})

test('390 px: zakładki, okresy i przyciski mają co najmniej 44 px; aktywne pozycje są oznaczone dla czytnika; Tab pokazuje fokus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page, DATA)
  for (const t of [/Portfel/, /Podatek/, /Transakcje/]) {
    await tab(page, t)
    await expect(page.locator('.tabbar button[aria-current="page"]')).toHaveCount(1)
    const low = await page.locator('button:visible').evaluateAll(bs => bs.filter(b => !b.classList.contains('sort')).map(b => ({ t: b.textContent, r: b.getBoundingClientRect() })).filter(x => x.r.height < 43.5 || x.r.width < 43.5).map(x => `${x.t} ${x.r.width}×${x.r.height}`))
    expect(low).toEqual([])
  }
  await tab(page, /Portfel/)
  await expect(page.getByRole('group', { name: 'Okres wykresu' }).getByRole('button', { name: 'Max' }).first()).toHaveAttribute('aria-pressed', /true|false/)
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid')
})
