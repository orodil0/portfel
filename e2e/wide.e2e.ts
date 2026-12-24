// 17b: szeroki ekran – pasek zakładek na górze, szczegóły pozycji obok listy, filtry historii obok listy. Dane fikcyjne.
import { test, expect, start, tab, acc, tx } from './helpers'

const SYMS = ['AAA.PL', 'BBB.PL', 'CCC.PL', 'DDD.PL', 'EEE.PL', 'FFF.PL', 'GGG.PL', 'HHH.PL', 'III.PL', 'JJJ.PL', 'KKK.PL', 'LLL.PL']
const DATA = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-02', 'DEPOSIT', { amount: 500000 }), ...SYMS.map((s, i) => tx('Test|1', '2025-02-03', 'BUY', { symbol: s, quantity: 10 + i, price: 100 }))],
  prices: SYMS.map((s, i) => ({ symbol: s, price: 100 + 5 * i, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
}
const rect = (page: import('@playwright/test').Page, sel: string) => page.locator(sel).first().evaluate(e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })

for (const width of [1024, 1440]) test(`${width} px: „Popraw” otwiera szczegóły obok listy, strona się nie przewija, lista zostaje z najważniejszymi kolumnami`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  const table = page.locator('#pozycje table.positions')
  await expect(table.locator('thead th:visible')).toHaveCount(10)
  const row = table.locator('tr[data-walor="FFF.PL"]')
  await row.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  await row.getByRole('button', { name: 'Popraw' }).click()
  const detail = page.getByRole('complementary', { name: 'Szczegóły pozycji' })
  await expect(detail.getByRole('heading', { name: 'Popraw pozycję' })).toBeVisible()
  await expect(detail).toContainText('FFF.PL')
  expect(await page.evaluate(() => window.scrollY)).toBe(y)
  // lista widoczna obok, zwężona do czterech kolumn; wybrany wiersz wyróżniony
  await expect(table.locator('thead th:visible')).toHaveText([/Walor/, /Wartość/, /Zysk niezrealizowany/, /Zysk %/])
  await expect(row).toHaveClass(/sel/)
  const list = await rect(page, '#pozycje'), side = await rect(page, '.split-detail')
  expect(list.right).toBeLessThanOrEqual(side.left)
  expect(side.right).toBeLessThanOrEqual(width)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  // szczegóły zostają na ekranie przy przewijaniu listy
  await expect(detail).toBeInViewport()
  // inna pozycja podmienia szczegóły bez przewijania strony
  const other = table.locator('tr[data-walor="GGG.PL"]')
  const y2 = await page.evaluate(() => window.scrollY)
  await other.getByRole('button', { name: 'Popraw' }).click()
  await expect(detail).toContainText('GGG.PL')
  expect(await page.evaluate(() => window.scrollY)).toBe(y2)
  await detail.getByRole('button', { name: 'Zamknij' }).click()
  await expect(detail).toHaveCount(0)
  await expect(table.locator('thead th:visible')).toHaveCount(10)
})

test('zmiana szerokości 1280 → 800 → 1280 zachowuje wybraną pozycję: obok listy albo zamiast niej', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  await page.locator('tr[data-walor="CCC.PL"]').getByRole('button', { name: 'Popraw' }).click()
  await expect(page.locator('.split-detail')).toContainText('CCC.PL')
  await page.setViewportSize({ width: 800, height: 1100 })
  await expect(page.locator('#popraw-pozycje')).toContainText('CCC.PL')
  await expect(page.locator('#pozycje')).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.locator('.split-detail')).toContainText('CCC.PL')
  await expect(page.locator('#pozycje tr.sel')).toHaveAttribute('data-walor', 'CCC.PL')
})

test('1280 px: pasek zakładek na górze nad paskiem widoku; Historia ma filtry w kolumnie z lewej, listę z prawej', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, DATA)
  const nav = await rect(page, 'nav.tabbar'), bar = await rect(page, '.toolbar')
  expect(nav.top).toBe(0)
  expect(bar.top).toBeGreaterThanOrEqual(nav.bottom - 1)
  // po przewinięciu oba paski zostają na górze, jeden pod drugim
  await page.evaluate(() => window.scrollTo(0, 600))
  const nav2 = await rect(page, 'nav.tabbar'), bar2 = await rect(page, '.toolbar')
  expect(nav2.top).toBe(0)
  expect(Math.abs(bar2.top - nav2.bottom)).toBeLessThanOrEqual(1)
  await tab(page, /Historia/)
  await expect(page.locator('#tx-filtry')).toHaveJSProperty('open', true)
  const side = await rect(page, '.hist-side'), main = await rect(page, '.hist-main')
  expect(side.right - side.left).toBeCloseTo(240, 0)
  expect(side.right).toBeLessThanOrEqual(main.left)
  await expect(page.locator('.hist-main .list .row').first()).toBeVisible()
  // filtr z kolumny działa na listę obok
  await page.locator('#tx-filtry').getByLabel('Tytuł lub nazwa waloru').fill('CCC.PL')
  await expect(page.locator('#tx-licznik')).toContainText('Znaleziono 1 z 13')
})

test('390 px: pasek zakładek zostaje na dole, filtry historii są zwinięte nad listą', async ({ page }) => {
  await start(page, DATA)
  const nav = await rect(page, 'nav.tabbar')
  expect(nav.bottom).toBe(844)
  await tab(page, /Historia/)
  await expect(page.locator('#tx-filtry')).toHaveJSProperty('open', false)
  const f = await rect(page, '#tx-filtry'), l = await rect(page, '.card.list')
  expect(f.bottom).toBeLessThanOrEqual(l.top)
})
