// Pozycje: przełącznik Lista | Mapa; odnośniki do listy trafiają do listy także z części „Mapa” i przy ukrytej sekcji. Dane fikcyjne.
import { test, expect, start, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const DATA = {
  accounts: [acc(1, 'Alfa'), acc(2, 'Beta')],
  tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|2', '2025-01-10', 'DEPOSIT', { amount: 3000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'BBB.PL', quantity: 5, price: 100 })],
  prices: ['AAA.PL', 'BBB.PL'].map(symbol => ({ symbol, price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
}
const ALL = ['tiles', 'networth', 'trend', 'value', 'top', 'map', 'open', 'closed', 'dividends', 'result', 'leaders', 'stocks', 'fx', 'structure']
const layout = (off: string[]) => ({ key: 'layout', value: ALL.map(id => ({ id, on: !off.includes(id) })) })
const mode = (page: Page) => page.getByRole('group', { name: 'Sposób pokazania pozycji' })

test('Pozycje otwierają listę; „Mapa” pokazuje mapy zamiast listy, wybór zostaje po odświeżeniu i zmianie widoku', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Pozycje/)
  await expect(mode(page).getByRole('button', { name: 'Lista' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pozycje')).toBeVisible()
  await expect(page.locator('#mapa-rachunkow, .mapcard')).toHaveCount(0)
  await mode(page).getByRole('button', { name: 'Mapa' }).click()
  await expect(page.locator('#mapa-rachunkow')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Mapa wyników' })).toBeVisible()
  await expect(page.locator('#pozycje')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('#mapa-rachunkow')).toBeVisible()
  await tab(page, /Pulpit/)
  await tab(page, /Pozycje/)
  await expect(mode(page).getByRole('button', { name: 'Mapa' })).toHaveAttribute('aria-pressed', 'true')
  // odnośnik „Wszystkie pozycje” z Pulpitu prowadzi do listy, choć ostatnio była mapa
  await tab(page, /Pulpit/)
  await page.locator('#najwieksze-pozycje').getByRole('link', { name: /Wszystkie pozycje/ }).click()
  await expect(page.locator('h1')).toHaveText('Pozycje')
  await expect(page.locator('#pozycje')).toBeInViewport()
  await expect(mode(page).getByRole('button', { name: 'Lista' })).toHaveAttribute('aria-pressed', 'true')
})

test('przełącznika nie ma, gdy mapa albo lista są wyłączone w układzie widoku', async ({ page }) => {
  await start(page, { ...DATA, meta: [layout(['map'])] })
  await tab(page, /Pozycje/)
  await expect(page.locator('#pozycje')).toBeVisible()
  await expect(mode(page)).toHaveCount(0)
  await start(page, { meta: [layout(['open', 'closed'])] })
  await tab(page, /Pozycje/)
  await expect(page.locator('#mapa-rachunkow')).toBeVisible()
  await expect(mode(page)).toHaveCount(0)
})

test('„Wszystkie pozycje” przy ukrytej sekcji „Aktualne pozycje”: widać podgląd listy i przycisk „Włącz”', async ({ page }) => {
  await start(page, { ...DATA, meta: [layout(['open'])] })
  await page.locator('#najwieksze-pozycje').getByRole('link', { name: /Wszystkie pozycje/ }).click()
  await expect(page.locator('h1')).toHaveText('Pozycje')
  await expect(page.locator('#ukryta-sekcja')).toContainText('Aktualne pozycje')
  await expect(page.locator('#pozycje')).toBeInViewport()
  await page.locator('#ukryta-sekcja').getByRole('button', { name: 'Włącz' }).click()
  await expect(page.locator('#ukryta-sekcja')).toHaveCount(0)
  await expect(page.locator('#pozycje')).toBeVisible()
})
