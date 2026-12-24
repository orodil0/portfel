/**
 * A15, A16, A17 w przeglądarce (kompilacja produkcyjna, IndexedDB, 390 px): symulacja podatku od zysków IKE/OKI liczona netto,
 * pozycja z kosztem 0 bez „Infinity”, stopa referencyjna NBP do podatku OKI zapisana i użyta po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, meta, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const IKE = acc(2, 'Moje IKE', { wrapper: 'IKE' }), OKI = acc(5, 'Moje OKI', { wrapper: 'OKI' }), Z = acc(1, 'Zwykły')
const price = (symbol: string, p: number) => ({ symbol, price: p, currency: 'PLN', asOf: '2026-12-01', source: 'ręcznie' })
const buy = (id: number, a: { key: string }, symbol: string, quantity: number, p: number) => ({ id, ...tx(a.key, '2026-01-05', 'BUY', { symbol, quantity, price: p }) })
const reopen = async (page: Page, name: RegExp) => { await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, name) }

test('A15: IKE +1000 zł i −400 zł – symulacja pokazuje 114,00 zł (nie 190,00 zł); pozycja bez ceny ma dopisek „bez wyceny: 1”', async ({ page }) => {
  await start(page, { accounts: [IKE], prices: [price('AAA', 200), price('BBB', 60)], tx: [
    { id: 1, ...tx(IKE.key, '2026-01-02', 'DEPOSIT', { amount: 3000 }) },
    buy(2, IKE, 'AAA', 10, 100), buy(3, IKE, 'BBB', 10, 100), buy(4, IKE, 'CCC', 1, 100)] })
  await tab(page, /IKE\/IKZE/)
  const kpi = page.locator('[data-unrealized]')
  await expect(kpi).toContainText('Podatek od obecnych zysków, gdyby sprzedać wszystko dziś na zwykłym rachunku')
  await expect(kpi.locator('b')).toHaveText('114,00 zł')
  await expect(kpi.locator('[data-unpriced]')).toHaveText(/bez wyceny: 1/)
})

test('A15: strata 500 zł na IKE nie obniża podatku od zysku 300 zł na OKI – 57,00 zł', async ({ page }) => {
  await start(page, { accounts: [IKE, OKI], prices: [price('AAA', 50), price('BBB', 130)], tx: [
    { id: 1, ...tx(IKE.key, '2026-01-02', 'DEPOSIT', { amount: 1000 }) }, { id: 2, ...tx(OKI.key, '2026-01-02', 'DEPOSIT', { amount: 1000 }) },
    buy(3, IKE, 'AAA', 10, 100), buy(4, OKI, 'BBB', 10, 100)] })
  await tab(page, /IKE\/IKZE/)
  await expect(page.locator('[data-unrealized] b')).toHaveText('57,00 zł')
  await expect(page.locator('[data-unpriced]')).toHaveCount(0)
})

test('A16: pozycja z kosztem 0 i wartością 500 zł – zamiast procentu „—” z opisem „koszt 0 zł”, nigdzie nie ma „Infinity”', async ({ page }) => {
  await start(page, { accounts: [Z], prices: [price('GRATIS', 50)], tx: [buy(1, Z, 'GRATIS', 10, 0)] })
  await expect(page.locator('.hero .big')).toBeVisible()
  await expect(page.locator('.app')).not.toContainText(/Infinity|NaN/) // pulpit
  await tab(page, /Pozycje/)
  // na telefonie wiersz pozycji jest zwinięty: podsumowanie, a komórka z procentem po rozwinięciu
  await expect(page.getByText('(koszt 0 zł)').first()).toBeVisible()
  await page.locator('tbody tr', { hasText: 'GRATIS' }).first().click()
  await expect(page.locator('[data-no-cost]').first()).toBeVisible()
  await expect(page.locator('.app')).not.toContainText(/Infinity|NaN/)
  const cell = page.locator('[data-col="zysk-pc"]', { has: page.locator('[data-no-cost]') })
  await expect(cell.first()).toContainText('koszt 0 zł')
  await expect(cell.locator('[data-no-cost]').first()).toHaveAttribute('title', 'koszt 0 zł (przydział lub wydzielenie)')
})

test('A16: wpłata 100 zł i wartość 1500 zł po roku – stopa roczna jest liczona (dawniej pusta)', async ({ page }) => {
  await start(page, { accounts: [Z], prices: [price('AAA', 150)], tx: [
    { id: 1, ...tx(Z.key, '2025-12-01', 'DEPOSIT', { amount: 100 }) }, { id: 2, ...tx(Z.key, '2025-12-01', 'BUY', { symbol: 'AAA', quantity: 10, price: 10 }) }] })
  await tab(page, /Analizy/)
  const kpi = page.locator('#wynik .kpi', { hasText: 'Stopa roczna' })
  await expect(kpi.locator('b')).toHaveText(/^\+1[0-9]{3},[0-9]{2}%$/)
  await expect(kpi.locator('[data-xirr-note]')).toHaveText('XIRR: uwzględnia, kiedy wpłacałeś')
})

test('A17: stopa referencyjna NBP zmieniona na 5,25% – zapisana, po przeładowaniu stawka OKI od 2028 r. 0,9975%; kalkulator przyjmuje obecną wartość OKI i wypisuje założenia', async ({ page }) => {
  await start(page, { accounts: [OKI], prices: [price('BBB', 9000)], tx: [
    { id: 1, ...tx(OKI.key, '2026-01-02', 'DEPOSIT', { amount: 90000 }) }, buy(2, OKI, 'BBB', 10, 9000)] })
  await tab(page, /IKE\/IKZE/)
  const field = page.getByLabel('Stopa referencyjna NBP w procentach')
  await expect(field).toHaveValue('3.75')
  await expect(page.locator('[data-oki-rate]')).toContainText('Przy stopie 3,75% to 0,7125% rocznie')
  await field.fill('5.25'); await field.press('Enter') // #229: zapis po Enter albo wyjściu z pola
  await expect.poll(() => meta(page, 'okiRefRate')).toBe(0.0525)
  await reopen(page, /IKE\/IKZE/)
  await expect(field).toHaveValue('5.25')
  await expect(page.locator('[data-oki-rate]')).toContainText('Przy stopie 5,25% to 0,9975% rocznie')
  const calc = page.locator('.card', { has: page.getByRole('heading', { name: /Co jeśli zainwestuję/ }) })
  await expect(calc.getByLabel('Obecna wartość OKI (zł)')).toHaveValue('90000')
  const list = calc.locator('[data-oki-assumptions]')
  await expect(list).toContainText('od 2028 r. 0,9975% (19% stopy referencyjnej NBP 5,25% z ustawień) – stopa stała przez cały horyzont')
  await expect(list).toContainText('waloryzacja od 2030 r. pominięta')
  await expect(list).toContainText(/obecna wartość 90\s000,00 zł zajmuje limit/)
  // lista założeń i pole mieszczą się w ekranie telefonu
  expect(await calc.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  // minimum 0,1% przy niskiej stopie
  await field.fill('0.4'); await field.press('Enter')
  await expect(page.locator('[data-oki-rate]')).toContainText('Przy stopie 0,4% to 0,1% rocznie')
})
