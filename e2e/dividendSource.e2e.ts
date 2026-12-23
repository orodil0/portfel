/**
 * A07 w przeglądarce: propozycja źródła dywidendy. Symbol GPW z podatkiem 15% nie dostaje „Polska, dopłata 0 zł”,
 * a symbol giełdy zagranicznej wypłacony w zł jest zagraniczny bez pytania. Zapisany wybór i ekran sprawdzane po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, meta, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })

test('A07: .PL z pobranym 15% czeka na decyzję (podatek 0 zł, 1 do sprawdzenia); po wyborze „zagranica” dopłata 4,00 zł; .US w zł od razu zagranica z dopłatą 4,00 zł', async ({ page }) => {
  await start(page, { accounts: [A], tx: [
    { id: 1, ...tx(A.key, '2026-05-05', 'DIVIDEND', { symbol: 'ZAGR.PL', amount: 100 }) }, { id: 2, ...tx(A.key, '2026-05-05', 'WHT', { symbol: 'ZAGR.PL', amount: -15 }) },
    { id: 3, ...tx(A.key, '2026-06-05', 'DIVIDEND', { symbol: 'XYZ.US', amount: 100 }) }, { id: 4, ...tx(A.key, '2026-06-05', 'WHT', { symbol: 'XYZ.US', amount: -15 }) }] })
  await tab(page, /Podatek/)
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Dywidendy' }) })
  await expect(card).toContainText('1 do sprawdzenia')
  await expect(card).toContainText('ZAGR.PL (Test 1): źródło do potwierdzenia (symbol GPW, pobrany podatek 15%)')
  // na telefonie wiersze dywidend są zwinięte (16) – rozwijamy oba
  const expand = async () => { for (const sym of ['ZAGR.PL', 'XYZ.US']) await card.getByRole('button', { name: new RegExp(sym.replace('.', '\\.')) }).click() }
  await expand()
  const pl = card.getByLabel('Źródło dywidendy ZAGR.PL'), us = card.getByLabel('Źródło dywidendy XYZ.US')
  await expect(pl.locator('option').first()).toHaveText('do potwierdzenia (symbol GPW, pobrany podatek 15%)')
  await expect(us.locator('option').first()).toHaveText('zagranica – propozycja (giełda zagraniczna (.US))')
  const due = page.locator('.card .row', { hasText: 'Dywidendy zagraniczne – do dopłaty' })
  await expect(due).toContainText('4,00 zł') // tylko XYZ.US
  await expect(due).toContainText('niepełne: 1 do sprawdzenia')

  await pl.selectOption('zagranica')
  await expect(due).toContainText('8,00 zł')
  expect(await meta(page, 'dividendSource')).toEqual({ 'ZAGR.PL': 'zagranica' })
  await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /Podatek/)
  await expand()
  await expect(due).toContainText('8,00 zł')
  await expect(due).not.toContainText('do sprawdzenia')
  await expect(card.getByLabel('Źródło dywidendy ZAGR.PL')).toHaveValue('zagranica')
})
