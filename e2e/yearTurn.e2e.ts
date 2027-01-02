/** #323: przełom roku. Pozostałe testy mają stały dzień (`NOW` w helpers.ts), więc rok sprawdzamy tu osobno. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const Z = acc(1, 'Zwykły'), IKE = acc(2, 'Moje IKE', { wrapper: 'IKE' })
const data = { accounts: [Z, IKE], tx: [
  { id: 1, ...tx(Z.key, '2026-02-02', 'DEPOSIT', { amount: 1000 }) },
  { id: 2, ...tx(Z.key, '2026-02-03', 'BUY', { symbol: 'AAA', quantity: 1, price: 1000 }) },
  { id: 3, ...tx(Z.key, '2026-03-03', 'SELL', { symbol: 'AAA', quantity: 1, price: 2000 }) },
  { id: 4, ...tx(IKE.key, '2026-02-02', 'DEPOSIT', { amount: 5000 }) },
] }
const at = (page: Page, when: string) => page.clock.setFixedTime(new Date(when))
const tile = (page: Page) => page.locator('[data-tax-tile]')
const limit = async (page: Page) => {
  await tab(page, /IKE\/IKZE/)
  const row = page.locator('table.collapse tr', { has: page.locator('[data-paid="IKE"]') })
  await row.locator('button.exp').click()
  return page.locator('table.collapse', { has: page.locator('[data-paid="IKE"]') })
}

test('31.12: pulpit i limity pokazują kończący się rok', async ({ page }) => {
  await at(page, '2026-12-31T12:00:00+01:00')
  await start(page, data)
  await expect(tile(page)).toContainText('Podatek 2026')
  await expect(tile(page).locator('b')).toHaveText('190,00 zł')
  const table = await limit(page)
  await expect(table).toContainText(/28\s260,00 zł/)
  await expect(page.locator('[data-paid="IKE"]')).toContainText(/5000,00 zł/)
})

test('1.01: nowy rok zaczyna od zera i z nowym limitem', async ({ page }) => {
  await at(page, '2027-01-01T00:30:00+01:00')
  await start(page, data)
  await expect(tile(page)).toContainText('Podatek 2027')
  await expect(tile(page).locator('b')).toHaveText('0,00 zł')
  const table = await limit(page)
  await expect(table).toContainText(/30\s099,00 zł/)
  await expect(page.locator('[data-paid="IKE"]')).toContainText('0,00 zł')
})

test('rok bez opublikowanego limitu: aplikacja mówi, że limitu nie ma', async ({ page }) => {
  await at(page, '2028-01-03T12:00:00+01:00')
  const IKZE = acc(3, 'Moje IKZE', { wrapper: 'IKZE' })
  await start(page, { accounts: [Z, IKE, IKZE], tx: [...data.tx, { id: 5, ...tx(IKZE.key, '2028-01-02', 'DEPOSIT', { amount: 1000 }) }] })
  await expect(tile(page)).toContainText('Podatek 2028')
  const table = await limit(page)
  // limit IKE 2028 nie jest znany: kolumny limitu i „zostało” puste, bez zgadywania kwoty z 2027
  await expect(table).not.toContainText(/30\s099/)
  await expect(table).toContainText('—')
  await expect(page.locator('[data-no-limit="2028"]')).toContainText('Brak limitu dla roku 2028')
})

test('po przełomie roku dane poprzedniego roku są nadal dostępne, także po przeładowaniu', async ({ page }) => {
  await at(page, '2027-01-01T00:30:00+01:00')
  await start(page, data)
  const check = async () => {
    await tab(page, /^Podatek$/)
    const year = page.locator('select', { has: page.locator('option', { hasText: '2026' }) }).first()
    await year.selectOption('2026')
    await expect(page.locator('.app')).toContainText('190,00 zł')
  }
  await check()
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  await check()
})

/** #326: ta sama karta przez północ – bez przeładowania. Powrót do karty udajemy zdarzeniem `focus`. */
const midnight = async (page: Page) => { await at(page, '2027-01-01T00:02:00+01:00'); await page.evaluate(() => window.dispatchEvent(new Event('focus'))) }
const yearBox = (page: Page) => page.locator('.card', { hasText: 'Rok podatkowy' }).locator('select')

test('#326: po północy w otwartej karcie podatek, symulacja i limity pokazują nowy rok', async ({ page }) => {
  await at(page, '2026-12-31T23:58:00+01:00')
  await start(page, data)
  await tab(page, /^Podatek$/)
  await expect(yearBox(page)).toHaveValue('2026')
  await midnight(page)
  await expect(yearBox(page)).toHaveValue('2027')
  await expect(yearBox(page).locator('option')).toHaveText(['2027', '2026'])
  await tab(page, /Optymalizuj/)
  await expect(page.locator('.app')).toContainText('2027: dochód ze zbycia 0,00 zł')
  await tab(page, /IKE\/IKZE/)
  await expect(page.locator('#limity select').first()).toHaveValue('2027')
})

test('#326: widoki otwarte w chwili północy – ręcznie wybrany rok i zaczęty wpis zostają przy swoim roku', async ({ page }) => {
  await at(page, '2026-12-31T23:58:00+01:00')
  await start(page, data)
  await tab(page, /IKE\/IKZE/)
  const years = page.locator('#limity select').first()
  const row = page.locator('table.collapse tr', { has: page.locator('[data-paid="IKE"]') })
  await row.locator('button.exp').click()
  await page.getByLabel('Wpłaty IKE 2026').fill('123')
  await midnight(page)
  await expect(years).toHaveValue('2026')
  await expect(page.getByLabel('Wpłaty IKE 2026')).toHaveValue('123')
  await tab(page, /^Podatek$/)
  await expect(yearBox(page)).toHaveValue('2027')
  await yearBox(page).selectOption('2026')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(yearBox(page)).toHaveValue('2026')
})

test('#326: limity bez żadnego wpisu przechodzą na nowy rok, gdy widok jest otwarty o północy', async ({ page }) => {
  await at(page, '2026-12-31T23:58:00+01:00')
  await start(page, data)
  await tab(page, /IKE\/IKZE/)
  await expect(page.locator('#limity select').first()).toHaveValue('2026')
  await midnight(page)
  await expect(page.locator('#limity select').first()).toHaveValue('2027')
})

test('#326: otwarty formularz straty i zmieniony plan wpłat zostają przy swoim roku; po zamknięciu widok przechodzi na nowy', async ({ page }) => {
  await at(page, '2026-12-31T23:58:00+01:00')
  await start(page, data)
  await tab(page, /^Podatek$/)
  await page.locator('[data-loss-new-amount]').fill('500')
  await midnight(page)
  await expect(yearBox(page)).toHaveValue('2026')
  await expect(page.locator('[data-loss-new-amount]')).toHaveValue('500')
  await page.locator('[data-loss-new-amount]').fill('')
  await midnight(page)
  await expect(yearBox(page)).toHaveValue('2027')
})

test('#326: rok bez limitu – limity i „Gdzie wpłacać” mówią o tym wprost', async ({ page }) => {
  await at(page, '2027-12-31T23:58:00+01:00')
  await start(page, data)
  await tab(page, /IKE\/IKZE/)
  await at(page, '2028-01-01T00:02:00+01:00')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('#limity select').first()).toHaveValue('2028')
  await expect(page.locator('[data-limit-missing]')).toContainText('2028')
  await expect(page.locator('[data-alloc-missing]')).toContainText('2028')
})
