/**
 * Sprzedaże z ostatnich sesji roku: liczone w roku rozrachunku; karta w Podatku wyjaśnia, dlaczego są w innym roku niż data zlecenia.
 * Dane fikcyjne.
 */
import { test, expect, start, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })
const data = () => ({ accounts: [A], tx: [
  { id: 1, ...tx(A.key, '2026-01-10', 'BUY', { symbol: 'AAA.PL', quantity: 3, price: 100 }) },
  { id: 2, ...tx(A.key, '2026-12-28', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 150 }) },
  { id: 3, ...tx(A.key, '2026-12-29', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 160 }) },
  { id: 4, ...tx(A.key, '2026-12-30', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 90 }) }] })

test('Podatek 2026: sprzedaże z 29 i 30.12 są policzone w 2027 (rok rozrachunku); w 2026 zostaje tylko sprzedaż z 28.12', async ({ page }) => {
  await start(page, data())
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2026')
  const card = page.locator('[data-year-edge]')
  await expect(card.locator('[data-edge-out] [data-edge-sale]')).toHaveCount(2)
  await expect(card.locator('[data-edge-out]')).toContainText('Zlecone w 2026 r., rozliczone dopiero w 2027 r. – policzone w 2027 r.')
  await expect(card.locator('[data-edge-out] [data-edge-sale]').first()).toContainText(/29\.12\.2026.*rozrachunek 0?4\.01\.2027.*60,00 zł/)
  await expect(card.locator('[data-edge-into]')).toHaveCount(0)
  await expect(page.locator('.kpis .kpi', { hasText: 'Przychód' }).first()).toContainText('150,00 zł')
  // rok 2027 jest na liście lat i zawiera obie sprzedaże: przychód 160 + 90, dochód 60 − 10
  await page.locator('.card.row select').first().selectOption('2027')
  await expect(page.locator('.kpis .kpi', { hasText: 'Przychód' }).first()).toContainText('250,00 zł')
  await expect(page.locator('.kpis .kpi', { hasText: 'Dochód' }).first()).toContainText('50,00 zł')
  await expect(card.locator('[data-edge-into] [data-edge-sale]')).toHaveCount(2)
  await expect(card.locator('[data-edge-into]')).toContainText('Zlecone w 2026 r., rozliczone w 2027 r. – policzone tutaj, w 2027 r.')
  await expect(card.locator('[data-edge-out]')).toHaveCount(0)
  await page.reload()
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2027')
  await expect(page.locator('[data-year-edge] [data-edge-sale]')).toHaveCount(2)
})

test('Podatek: rok bez sprzedaży z ostatnich sesji nie ma karty', async ({ page }) => {
  const d = data(); d.tx = d.tx.slice(0, 2)
  await start(page, d)
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2026')
  await expect(page.locator('.kpis .kpi', { hasText: 'Przychód' }).first()).toContainText('150,00 zł')
  await expect(page.locator('[data-year-edge]')).toHaveCount(0)
})
