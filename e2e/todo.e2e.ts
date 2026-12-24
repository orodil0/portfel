// Pulpit: jedna karta „Do zrobienia” – widać najpilniejszą sprawę, reszta pod „+N inne”. Dane fikcyjne.
import { test, expect, open, seed, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const BUY = [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 })]
const PRICE = [{ symbol: 'AAA.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }]
// jak nowa karta przeglądarki: bez zapamiętanego rozwinięcia
async function fresh(page: Page, data: Record<string, unknown[]>) {
  await open(page)
  await page.evaluate(() => sessionStorage.setItem('portfel:todo', 'first'))
  await seed(page, { ...data, meta: [{ key: 'accepted', value: true }] })
}
const todo = (page: Page) => page.locator('#do-zrobienia')

test('dwie sprawy: widać najpilniejszą i licznik; „+1 inna” pokazuje resztę, wybór zostaje po odświeżeniu', async ({ page }) => {
  await fresh(page, { accounts: [acc(1, 'Alfa', { wrapperSet: false })], tx: BUY })
  await expect(todo(page).getByRole('heading', { name: 'Do zrobienia (2)' })).toBeVisible()
  await expect(todo(page).getByRole('heading', { name: /Sprawdź rodzaj rachunków/ })).toBeVisible()
  await expect(page.locator('#brakujace-ceny')).toBeHidden()
  await todo(page).getByRole('button', { name: '+1 inna' }).click()
  await expect(page.locator('#brakujace-ceny')).toBeVisible()
  await page.reload()
  await expect(page.locator('#brakujace-ceny')).toBeVisible()
  await todo(page).getByRole('button', { name: 'Pokaż tylko najpilniejszą' }).click()
  await expect(page.locator('#brakujace-ceny')).toBeHidden()
  // załatwiona sprawa znika, następna zajmuje jej miejsce bez nagłówka z licznikiem
  await todo(page).getByLabel('Rodzaj rachunku Alfa').selectOption('IKE')
  await expect(page.locator('#brakujace-ceny')).toBeVisible()
  await expect(todo(page).getByRole('heading', { name: /Do zrobienia/ })).toHaveCount(0)
})

test('odnośnik do schowanej sprawy rozwija listę i przewija do niej – z Pulpitu i z innego widoku', async ({ page }) => {
  await fresh(page, { accounts: [acc(1, 'Alfa', { wrapperSet: false })], tx: BUY })
  await expect(page.locator('#brakujace-ceny')).toBeHidden()
  await page.locator('.tiles a[href="#brakujace-ceny"]').first().click()
  await expect(page.locator('#brakujace-ceny')).toBeInViewport()

  await todo(page).getByRole('button', { name: 'Pokaż tylko najpilniejszą' }).click()
  await tab(page, /Pozycje/)
  await page.locator('[data-unpriced-note] a[href="#brakujace-ceny"]').click()
  await expect(page.locator('h1')).toHaveText('Pulpit')
  await expect(page.locator('#brakujace-ceny')).toBeInViewport()
})

test('bez spraw karta nie zajmuje miejsca', async ({ page }) => {
  await fresh(page, { accounts: [acc(1, 'Alfa')], tx: BUY, prices: PRICE })
  await expect(page.locator('.tiles')).toBeVisible()
  await expect(todo(page)).toBeHidden()
})

test('jedna sprawa: karta bez nagłówka z licznikiem i bez przycisku', async ({ page }) => {
  await fresh(page, { accounts: [acc(1, 'Alfa')], tx: BUY })
  await expect(page.locator('#brakujace-ceny')).toBeVisible()
  await expect(todo(page).locator('[data-todo-more]')).toHaveCount(0)
})
