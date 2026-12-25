/** P1-1/P1-2 w przeglądarce: dopłata od dywidend zagranicznych osobno dla każdej wypłaty; podatek ze stycznia w roku grudniowej dywidendy. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })
const row = (page: import('@playwright/test').Page, label: string) => page.locator('.card .row', { hasText: label }).first()

test('dwie wypłaty po 100 zł, podatek 30 zł tylko przy pierwszej: dopłata 19 zł, nie 8 zł', async ({ page }) => {
  await start(page, { accounts: [A], tx: [
    { id: 1, ...tx(A.key, '2026-03-02', 'DIVIDEND', { symbol: 'AAA.US', amount: 100 }) },
    { id: 2, ...tx(A.key, '2026-03-02', 'WHT', { symbol: 'AAA.US', amount: -30 }) },
    { id: 3, ...tx(A.key, '2026-09-02', 'DIVIDEND', { symbol: 'AAA.US', amount: 100 }) }] })
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2026')
  await expect(row(page, 'Dywidendy zagraniczne – do dopłaty')).toContainText('19,00 zł')
  await page.reload()
  await tab(page, /Podatek/)
  await expect(row(page, 'Dywidendy zagraniczne – do dopłaty')).toContainText('19,00 zł')
})

test('dywidenda 31.12.2025 i podatek z 2.01.2026: dopłata 4 zł w 2025, rok 2026 bez sprawy „podatek bez dywidendy”', async ({ page }) => {
  await start(page, { accounts: [A], tx: [
    { id: 1, ...tx(A.key, '2025-12-31', 'DIVIDEND', { symbol: 'AAA.US', amount: 100 }) },
    { id: 2, ...tx(A.key, '2026-01-02', 'WHT', { symbol: 'AAA.US', amount: -15 }) }] })
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2025')
  await expect(row(page, 'Dywidendy zagraniczne – do dopłaty')).toContainText('4,00 zł')
  await page.locator('.card.row select').first().selectOption('2026')
  await expect(row(page, 'Dywidendy zagraniczne – do dopłaty')).toContainText('0,00 zł')
  await expect(page.getByText('podatek bez dywidendy')).toHaveCount(0)
})
