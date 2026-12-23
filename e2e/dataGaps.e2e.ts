/** 10: wycena częściowa i brak danych – suma bez części cen jest oznaczona, a brak ma jeden komunikat. Dane fikcyjne. */
import { test, expect, start, seed, acc, tx } from './helpers'

const A = acc(1, 'A')
const base = () => ({ accounts: [A], tx: [
  { id: 1, ...tx(A.key, '2026-01-02', 'DEPOSIT', { amount: 22198 }) },
  { id: 2, ...tx(A.key, '2026-01-05', 'BUY', { symbol: 'AAA', quantity: 10, price: 200 }) }] })
const valueCard = (page: import('@playwright/test').Page) => page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) })

test('10: pozycja bez ceny – „Znana wartość” w karcie głównej i w pasku, szacunek po koszcie z kwotą różnicy; po dodaniu ceny karta i koniec wykresu równe co do grosza', async ({ page }) => {
  await start(page, base())
  const hero = page.locator('.hero')
  await expect(hero.locator('[data-value-label]')).toHaveText('Znana wartość · brak ceny 1 poz.')
  await expect(hero.locator('[data-value]')).toHaveText('20 198,00 zł')
  await expect(hero.locator('[data-cost-estimate]')).toHaveText('Szacunek po koszcie 22 198,00 zł (w tym 2000,00 zł bez ceny)')
  await expect(hero.locator('[data-gap="price"]')).toContainText('Brak bieżącej ceny: 1 poz.')
  await expect(hero.locator('[data-gap="price"]').getByRole('link', { name: 'Uzupełnij ceny ›' })).toBeVisible()
  await expect(page.locator('.toolbar-value')).toHaveText('20 198,00 zł · bez 1 ceny')
  // kilka braków naraz: najważniejszy w wierszu, reszta pod licznikiem
  await expect(hero.locator('[data-gap-more] summary')).toHaveText('+1 inny ›')
  // wykres wartości: ta sama kwota szacunku
  await valueCard(page).getByRole('button', { name: '1M', exact: true }).click()
  await expect(valueCard(page).locator('[data-chart-estimate]')).toHaveText('Szacunek po koszcie 22 198,00 zł (w tym 2000,00 zł bez ceny)')
  // zysk przy braku ceny: „—” z przyczyną, nigdy 0
  const tile = page.locator('.tiles .kpi').first()
  await expect(tile.locator('b')).toHaveText('—')
  await expect(tile).toContainText('brak ceny 1 poz.')

  // po dodaniu ceny (i po przeładowaniu): wartość w karcie głównej = koniec wykresu, bez oznaczeń sumy częściowej
  await seed(page, { prices: [{ symbol: 'AAA', price: 215.37, currency: 'PLN', asOf: new Date().toISOString().slice(0, 10), source: 'ręcznie' }] })
  await expect(hero.locator('[data-value-label]')).toHaveText('Wartość · A')
  await expect(hero.locator('[data-value]')).toHaveText('22 351,70 zł')
  await expect(hero.locator('[data-cost-estimate]')).toHaveCount(0)
  await expect(page.locator('.toolbar-value')).toHaveText('22 351,70 zł')
  await expect(valueCard(page).locator('[data-chart-end]')).toHaveText('22 351,70 zł')
  // operacje są, notowań historycznych nie ma (plik notowań odpowiada 404): jeden komunikat o tym braku
  await expect(hero.locator('[data-gap="quotes"]')).toContainText('Masz operacje, brakuje notowań za wybrany okres')
})

test('10: sama gotówka z kompletem danych – karta główna bez komunikatów o brakach', async ({ page }) => {
  await start(page, { accounts: [A], tx: [{ id: 1, ...tx(A.key, '2026-01-02', 'DEPOSIT', { amount: 100 }) }] })
  await expect(page.locator('.hero [data-gap]')).toHaveCount(0)
  await expect(page.locator('.hero [data-value-label]')).toHaveText('Wartość · A')
})
