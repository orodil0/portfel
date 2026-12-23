/** Plan po audycie, pozycja 16: na telefonie dywidendy i limity zwinięte z rozwinięciem, ręczny stan rachunku w kolumnie. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const DATA = {
  accounts: [acc(1, 'Alfa'), acc(2, 'IKE', { wrapper: 'IKE' })],
  tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2026-03-10', 'DIVIDEND', { symbol: 'ABC.PL', amount: 1200 }), tx('Test|1', '2026-03-10', 'WHT', { symbol: 'ABC.PL', amount: -228 }),
    tx('Test|2', '2026-02-01', 'DEPOSIT', { amount: 10000 })],
}

for (const width of [320, 390]) test(`${width} px: wiersze dywidend i limitów rozwijają szczegóły, bez przewijania w bok`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 })
  await start(page, DATA)
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  await tab(page, /Podatek/)
  const div = page.locator('.card', { has: page.getByRole('heading', { name: 'Dywidendy' }) })
  const btn = div.getByRole('button', { name: /ABC/ })
  await expect(btn).toContainText('netto 972,00 zł')
  await expect(div.locator('td[data-label="Brutto"]')).toBeHidden()
  await btn.click()
  await expect(div.locator('td[data-label="Brutto"]')).toBeVisible()
  expect(await fits()).toBe(true)
  await tab(page, /IKE\/IKZE/)
  const lim = page.locator('.card', { has: page.getByRole('heading', { name: 'Limity wpłat' }) })
  const ike = lim.getByRole('button', { name: /^IKE/ }).first()
  await expect(ike).toContainText('zostało')
  await expect(lim.getByLabel(/^Wpłaty IKE /)).toBeHidden()
  await ike.click()
  await expect(lim.getByLabel(/^Wpłaty IKE /)).toBeVisible()
  expect(await fits()).toBe(true)
})

test('od 600 px tabele są zwykłe: bez przycisków rozwijania, wszystkie kolumny widoczne', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 })
  await start(page, DATA)
  await tab(page, /Podatek/)
  const div = page.locator('.card', { has: page.getByRole('heading', { name: 'Dywidendy' }) })
  await expect(div.locator('td[data-label="Brutto"]')).toBeVisible()
  await expect(div.locator('button.exp')).toBeHidden()
})

test('390 px: ręczny stan rachunku – pola jedno pod drugim, mieszczą się w ekranie', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await start(page, DATA)
  await tab(page, /Więcej/)
  await page.getByRole('button', { name: 'Stan na dzień' }).first().click()
  await page.getByRole('button', { name: '+ Papier (jednostki × cena)' }).click()
  const cells = page.locator('table.stack td[data-label]')
  await expect(cells.first()).toBeVisible()
  for (const i of await page.locator('table.stack input, table.stack select').all()) {
    const b = (await i.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('język i daty (#07): nagłówek to nazwa widoku, daty DD.MM.RRRR, źródło po polsku', async ({ page }) => {
  await start(page, DATA)
  for (const [t, h] of [[/Pozycje/, 'Pozycje'], [/Podatek/, 'Podatki'], [/Transakcje/, 'Historia'], [/Więcej/, 'Dane i ustawienia']] as const) {
    await tab(page, t)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(h)
  }
  await tab(page, /Transakcje/)
  const list = page.locator('.card.list')
  await expect(list).toContainText('10.03.2026')
  await expect(list).toContainText('Ręcznie')
  await expect(list).not.toContainText('manual')
  await expect(list).not.toContainText('2026-03-10')
})
