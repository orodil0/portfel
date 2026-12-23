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

test('302 operacje: najstarsza wpłata jest osiągalna ze strony 4, a wiersz otwiera edycję klawiaturą (Enter)', async ({ page }) => {
  const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)
  await start(page, { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', '2020-01-01', 'DEPOSIT', { amount: 777 }), ...Array.from({ length: 301 }, (_, i) => tx('Test|1', day(i), 'FEE', { amount: -1 }))] })
  await tab(page, /Transakcje/)
  const rows = page.locator('.card.list .row.tap')
  await expect(page.locator('#tx-licznik')).toContainText('Znaleziono 302 z 302 transakcji')
  await expect(rows).toHaveCount(100)
  await expect(page.locator('.card.list')).not.toContainText('777')
  await expect(page.locator('#tx-strony')).toContainText('Strona 1 z 4')
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Następna' }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Następna' })).toBeDisabled()
  const old = page.getByRole('button', { name: /Edytuj: Wpłata.* z 01\.01\.2020/ })
  await expect(old).toHaveCount(1)
  // klawiatura: fokus na wierszu, Enter otwiera edycję
  await old.focus()
  await expect(old).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.card.form')).toBeVisible()
  await expect(page.locator('.card.form input[type=number]').first()).toHaveValue('777')
  // bez zmian w bazie – Anuluj wraca do listy
  await page.getByRole('button', { name: 'Anuluj' }).click()
  await expect(page.locator('.card.form')).toHaveCount(0)
})

test('#02: szukanie słowami, filtry z chipami, pusty wynik i powrót na tę samą stronę', async ({ page }) => {
  const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)
  await start(page, { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', '2019-03-14', 'DEPOSIT', { amount: 1000 }), ...Array.from({ length: 150 }, (_, i) => tx('Test|1', day(i), 'FEE', { amount: -1 }))] })
  await tab(page, /Transakcje/)
  const rows = page.locator('.card.list .row.tap'), search = page.getByRole('searchbox', { name: 'Szukaj operacji' })
  await search.fill('wpłata 14.03.2019')
  await expect(rows).toHaveCount(1)
  await search.fill('brak takiego')
  await expect(page.locator('.card.list')).toContainText('Brak transakcji')
  await page.getByRole('button', { name: 'Wyczyść filtry' }).click()
  await expect(rows).toHaveCount(100)
  await page.getByRole('button', { name: 'Następna' }).click()
  // edycja i powrót zostawiają stronę
  await rows.first().click()
  await page.getByRole('button', { name: 'Anuluj' }).click()
  await expect(page.locator('#tx-strony')).toContainText('Strona 2 z 2')
  // zmiana filtra wraca na stronę 1 i daje chip
  await page.locator('#tx-filtry summary').click()
  await page.locator('#tx-filtry').getByLabel('Rodzaj operacji').selectOption('DEPOSIT')
  await expect(rows).toHaveCount(1)
  await page.getByRole('button', { name: /Usuń filtr Rodzaj/ }).click()
  await expect(page.locator('#tx-strony')).toContainText('Strona 1 z 2')
})
