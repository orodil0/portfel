/** Uwaga z odbioru fali 1 (zalecenie 01): „Pokaż wpis” przewija do wpisu raz; późniejsze przeliczenia danych nie zabierają ekranu. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

test('po „Pokaż wpis” zmiana danych w drugiej karcie nie przewija listy z powrotem do wpisu', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await start(page, { accounts: [acc(1, 'Alfa')], tx: Array.from({ length: 80 }, (_, i) => tx('Test|1', `2026-${String(1 + (i % 9)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`, 'DEPOSIT', { amount: 100 + i })) })
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: '+ Dodaj' }).click()
  const form = page.locator('.card.form')
  await form.getByLabel('Typ').selectOption('DEPOSIT')
  await form.locator('input[type=datetime-local]').fill('2020-04-01T10:00') // najstarszy wpis – na końcu listy
  await form.locator('input[type=number]').first().fill('777')
  await form.locator('button.primary').click()
  await page.getByRole('button', { name: 'Pokaż wpis' }).click()
  const row = page.locator('.row.tap', { hasText: '777' })
  await expect(row).toBeInViewport()
  const at = await page.evaluate(() => window.scrollY)
  expect(at).toBeGreaterThan(500)
  // użytkownik przewija na górę listy
  await page.evaluate(() => window.scrollTo(0, 0))
  // dane zmieniają się w drugiej karcie (zmiana nazwy rachunku) – pierwsza karta przelicza model
  const other = await context.newPage()
  await other.goto('./'); await tab(other, /Więcej/)
  await other.locator('#rachunki input[value="Alfa"]').fill('Beta'); await other.locator('#rachunki input[value="Beta"]').press('Enter')
  await page.bringToFront()
  await expect(page.locator('main')).toContainText('Beta')
  await page.waitForTimeout(800)
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(50)
  // wpis nadal jest na liście
  await expect(row).toHaveCount(1)
})
