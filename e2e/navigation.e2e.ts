// 06 (wariant „Podatki osobno”): pięć zakładek, „Dane i ustawienia” pod ⚙ w nagłówku, widok w adresie (?v=), części zakładki Podatki.
import { test, expect, start, acc, tx } from './helpers'

const DATA = {
  accounts: [acc(1, 'Alfa'), acc(2, 'Emerytura', { wrapper: 'IKE' })],
  tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }), tx('Test|2', '2025-02-10', 'DEPOSIT', { amount: 1000 })],
  prices: [{ symbol: 'AAA.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
}
const bar = (page: import('@playwright/test').Page) => page.locator('nav.tabbar')
const view = (page: import('@playwright/test').Page) => page.evaluate(() => new URLSearchParams(location.search).get('v'))

test('pasek ma pięć zakładek; sekcje dawnego Portfela są w Pulpicie, Pozycjach i Analizach, wybrany portfel i okres wspólne', async ({ page }) => {
  await start(page, DATA)
  await expect(bar(page).getByRole('button')).toHaveText([/Pulpit/, /Pozycje/, /Analizy/, /Podatki/, /Historia/])
  await expect(page.locator('h1')).toHaveText('Pulpit')
  await expect(page.locator('.tiles')).toBeVisible()
  await expect(page.locator('#pozycje, #wynik')).toHaveCount(0)
  await page.getByRole('group', { name: 'Okres', exact: true }).getByRole('button', { name: '1M' }).click()
  const scope = page.getByRole('toolbar', { name: 'Widok portfela' }).locator('select')
  await scope.selectOption({ label: await scope.locator('option', { hasText: 'Alfa' }).first().innerText() })
  const chosen = await scope.inputValue()

  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  await expect(page.locator('h1')).toHaveText('Pozycje')
  await expect(page.locator('#pozycje')).toBeVisible()
  await expect(page.locator('.tiles, #wynik')).toHaveCount(0)
  await expect(scope).toHaveValue(chosen)
  await expect(page.getByRole('group', { name: 'Okres', exact: true }).getByRole('button', { name: '1M' })).toHaveAttribute('aria-pressed', 'true')

  await bar(page).getByRole('button', { name: 'Analizy' }).click()
  await expect(page.locator('#wynik')).toBeVisible()
  await expect(page.locator('.tiles, #pozycje')).toHaveCount(0)
  await expect(scope).toHaveValue(chosen)
  // edytor układu dotyczy sekcji bieżącego widoku
  await page.getByRole('button', { name: 'Układ widoku' }).click()
  await expect(page.getByRole('heading', { name: 'Układ widoku: Analizy' })).toBeVisible()
  await expect(page.getByLabel(/Wynik od początku/)).toBeVisible()
  await expect(page.getByLabel(/Aktualne pozycje/)).toHaveCount(0)
})

test('Podatki: PIT-38, „Co jeśli sprzedam” i IKE/IKZE/OKI pod jednym miejscem; wybrana część zostaje po zmianie zakładki', async ({ page }) => {
  await start(page, DATA)
  await bar(page).getByRole('button', { name: 'Podatki' }).click()
  const parts = page.getByRole('group', { name: 'Część podatków' })
  await expect(parts.getByRole('button')).toHaveText(['PIT-38', 'Co jeśli sprzedam', 'IKE/IKZE/OKI'])
  await expect(parts.getByRole('button', { name: 'PIT-38' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-scope]')).toContainText('wszystkie rachunki zwykłe')
  await parts.getByRole('button', { name: 'Co jeśli sprzedam' }).click()
  await expect(page.getByRole('heading', { name: 'Co jeśli sprzedam?' })).toBeVisible()
  await parts.getByRole('button', { name: 'IKE/IKZE/OKI' }).click()
  await expect(page.locator('[data-scope]')).toContainText('IKE, IKZE i OKI')
  await bar(page).getByRole('button', { name: 'Historia' }).click()
  await bar(page).getByRole('button', { name: 'Podatki' }).click()
  await expect(parts.getByRole('button', { name: 'IKE/IKZE/OKI' })).toHaveAttribute('aria-pressed', 'true')
})

test('⚙ w nagłówku otwiera „Dane i ustawienia”; widok jest w adresie, zostaje po odświeżeniu, a Wstecz wraca do poprzedniego', async ({ page }) => {
  await start(page, DATA)
  expect(await view(page)).toBeNull()
  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  expect(await view(page)).toBe('pozycje')
  const gear = page.locator('header').getByRole('button', { name: 'Dane i ustawienia' })
  const box = (await gear.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44); expect(box.height).toBeGreaterThanOrEqual(44)
  await gear.click()
  expect(await view(page)).toBe('dane')
  await expect(page.locator('h1')).toHaveText('Dane i ustawienia')
  await expect(gear).toHaveAttribute('aria-current', 'page')
  await expect(bar(page).locator('[aria-current="page"]')).toHaveCount(0)
  for (const h of ['Rachunki', 'Kopia zapasowa i inne urządzenia']) await expect(page.getByRole('heading', { name: h, exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator('h1')).toHaveText('Dane i ustawienia')
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('Pozycje')
  expect(await view(page)).toBe('pozycje')
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('Pulpit')
  expect(await view(page)).toBeNull()
  // nieznana nazwa widoku w adresie otwiera Pulpit
  await page.goto('./?v=nie-ma')
  await expect(page.locator('h1')).toHaveText('Pulpit')
})

test('odnośnik do celu w innym widoku przełącza widok: brak ceny z Pozycji prowadzi na Pulpit', async ({ page }) => {
  await start(page, { ...DATA, prices: [] })
  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  await page.locator('[data-unpriced-note]').getByRole('link', { name: 'Uzupełnij ceny' }).click()
  await expect(page.locator('h1')).toHaveText('Pulpit')
  await expect(page.locator('#brakujace-ceny')).toBeInViewport()
})

test('Pozycje: przełącznik Inwestycje · Majątek; majątek dostępny także bez rachunków, wybór zostaje po zmianie zakładki', async ({ page }) => {
  await start(page, DATA)
  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  const parts = page.getByRole('group', { name: 'Część pozycji' })
  await expect(parts.getByRole('button')).toHaveText(['Inwestycje', 'Majątek'])
  await expect(page.locator('#pozycje')).toBeVisible()
  await expect(page.locator('#oszczednosci')).toHaveCount(0)
  await parts.getByRole('button', { name: 'Majątek' }).click()
  for (const id of ['#oszczednosci', '#zobowiazania']) await expect(page.locator(id)).toBeVisible()
  await expect(page.locator('#pozycje, .hero')).toHaveCount(0)
  await bar(page).getByRole('button', { name: 'Historia' }).click()
  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  await expect(page.locator('#oszczednosci')).toBeVisible()
  // w „Dane i ustawienia” kart majątku już nie ma
  await page.locator('header').getByRole('button', { name: 'Dane i ustawienia' }).click()
  await expect(page.getByRole('heading', { name: 'Rachunki', exact: true })).toBeVisible()
  await expect(page.locator('#oszczednosci, #zobowiazania')).toHaveCount(0)
})

test('bez żadnego rachunku: Pozycje › Majątek pozwala wpisać oszczędności', async ({ page }) => {
  await start(page)
  await bar(page).getByRole('button', { name: 'Pozycje' }).click()
  await expect(page.locator('main')).toContainText('Najpierw dodaj dane')
  await page.getByRole('group', { name: 'Część pozycji' }).getByRole('button', { name: 'Majątek' }).click()
  await expect(page.locator('#oszczednosci').getByRole('button', { name: '+ Dodaj oszczędności' })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('Najpierw dodaj dane')
})
