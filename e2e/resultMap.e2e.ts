/** Mapa wyników: napisy mieszczą się w kafelkach, najechanie/dotknięcie pokazuje szczegóły, kliknięcie prowadzi do pozycji. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ'].map(s => `${s}DLUGA.PL`)
const DATA = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-02', 'DEPOSIT', { amount: 500000 }), ...SYMS.map((s, i) => tx('Test|1', '2025-02-03', 'BUY', { symbol: s, quantity: 10 * (i === 0 ? 40 : 10 - i), price: 100 }))],
  prices: SYMS.map((s, i) => ({ symbol: s, price: 100 + 7 * i, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
}
const map = (page: import('@playwright/test').Page) => page.locator('.treemap.res')

for (const width of [320, 390, 1440]) test(`${width} px: żaden widoczny napis w kafelku nie jest ucięty od dołu`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  await expect(map(page).locator('.tile')).toHaveCount(10)
  const cut = await map(page).locator('.tile').evaluateAll(tiles => tiles.flatMap(t => {
    const box = t.getBoundingClientRect()
    return [...t.querySelectorAll<HTMLElement>('.in > *')].filter(e => e.offsetParent !== null && e.getBoundingClientRect().bottom > box.bottom + 1).map(e => `${t.getAttribute('aria-label')}: ${e.textContent}`)
  }))
  expect(cut).toEqual([])
})

test('mysz: najechanie pokazuje szczegóły w granicach mapy, kliknięcie przewija do pozycji i ją wyróżnia', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Pozycje/)
  const tile = map(page).locator('.tile').last()
  await tile.scrollIntoViewIfNeeded()
  await tile.hover()
  const card = page.locator('.mapcard')
  await expect(card).toContainText('Wartość')
  const [c, m] = [(await card.boundingBox())!, (await map(page).boundingBox())!]
  expect(c.x).toBeGreaterThanOrEqual(m.x - 1)
  expect(c.x + c.width).toBeLessThanOrEqual(m.x + m.width + 1)
  const name = (await card.locator('b').textContent())!
  await tile.click()
  const row = page.locator(`tr[data-walor="${name}"]`)
  await expect(row).toBeInViewport()
  await expect(row).toHaveClass(/flash/)
})

test.describe('dotyk', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('pierwsze dotknięcie pokazuje szczegóły, przycisk prowadzi do pozycji; ukryta sekcja pokazuje podgląd', async ({ page }) => {
    await start(page, DATA)
    await tab(page, /Pozycje/)
    await page.getByRole('button', { name: 'Układ widoku' }).click()
    await page.getByLabel(/Aktualne pozycje/).click()
    await expect(page.locator('#pozycje')).toHaveCount(0)
    await page.getByRole('button', { name: 'Gotowe' }).click()
    const tile = map(page).locator('.tile').first()
    // mapa leży niżej niż przed podziałem widoków: karta szczegółów ma się zmieścić na ekranie nad paskiem zakładek
    await map(page).evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await tile.tap()
    await expect(page.locator('.mapcard')).toContainText('Zysk niezrealizowany')
    // karta pojawia się z animacją – dotknięcie dopiero po jej zakończeniu
    await page.locator('.mapcard').evaluate(e => Promise.all(e.getAnimations().map(a => a.finished)))
    await page.getByRole('button', { name: 'Pokaż pozycję ›' }).tap()
    await expect(page.locator('#ukryta-sekcja')).toContainText('jest ukryta')
    await expect(page.locator('tr[data-walor="AAADLUGA.PL"]')).toBeInViewport()
    await page.getByRole('button', { name: 'Włącz' }).tap()
    await expect(page.locator('#ukryta-sekcja')).toHaveCount(0)
  })
})
