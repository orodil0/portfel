/**
 * Sprzedaże z ostatnich sesji roku: karta „porównaj z PIT-8C” w Podatku (rozrachunek w następnym roku). Liczenie się nie zmienia.
 * Dane fikcyjne.
 */
import { test, expect, start, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })
const data = () => ({ accounts: [A], tx: [
  { id: 1, ...tx(A.key, '2026-01-10', 'BUY', { symbol: 'AAA.PL', quantity: 3, price: 100 }) },
  { id: 2, ...tx(A.key, '2026-12-28', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 150 }) },
  { id: 3, ...tx(A.key, '2026-12-29', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 160 }) },
  { id: 4, ...tx(A.key, '2026-12-30', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 90 }) }] })

test('Podatek 2026: sprzedaże z 29 i 30.12 na liście „rozliczone dopiero w 2027”, kwoty PIT-38 bez zmian; w 2027 ta sama lista jako rozliczone w tym roku', async ({ page }) => {
  await start(page, data())
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2026')
  const card = page.locator('[data-year-edge]')
  await expect(card.locator('[data-edge-out] [data-edge-sale]')).toHaveCount(2)
  await expect(card.locator('[data-edge-out]')).toContainText('Policzone tutaj w 2026 r., rozliczone dopiero w 2027 r.')
  await expect(card.locator('[data-edge-out] [data-edge-sale]').first()).toContainText(/29\.12\.2026.*rozrachunek 0?4\.01\.2027.*60,00 zł/)
  await expect(card.locator('[data-edge-out]')).toContainText(/dochód razem 50,00 zł/)
  await expect(card.locator('[data-edge-into]')).toHaveCount(0)
  // liczenie bez zmian: przychód 150 + 160 + 90
  await expect(page.locator('.kpis .kpi', { hasText: 'Przychód' }).first()).toContainText('400,00 zł')
  await page.reload()
  await tab(page, /Podatek/)
  await expect(page.locator('[data-year-edge] [data-edge-sale]')).toHaveCount(2)
})

test('Podatek: rok bez sprzedaży z ostatnich sesji nie ma karty', async ({ page }) => {
  const d = data(); d.tx = d.tx.slice(0, 2)
  await start(page, d)
  await tab(page, /Podatek/)
  await expect(page.locator('.kpis .kpi', { hasText: 'Przychód' }).first()).toContainText('150,00 zł')
  await expect(page.locator('[data-year-edge]')).toHaveCount(0)
})
