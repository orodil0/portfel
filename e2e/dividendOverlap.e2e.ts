/** Audyt #164: kwoty dywidend w tabelach aktualnych i zamkniętych pozycji pokrywają się – obie tabele to opisują, kwoty bez zmian. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const pos = (s: string, sale: string, pay: string) => [
  tx('Test|1', '2025-01-15', 'BUY', { symbol: s, quantity: 100, price: 100 }),
  tx('Test|1', sale, 'SELL', { symbol: s, quantity: 99, price: 100 }),
  tx('Test|1', pay, 'DIVIDEND', { symbol: s, amount: 150 }),
]

test('trzy kolejności dywidendy i sprzedaży: opis pokrywania w obu tabelach, kwoty bez zmian', async ({ page }) => {
  const syms = ['AAA.PL', 'BBB.PL', 'CCC.PL']
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 50000 }),
      ...pos('AAA.PL', '2025-03-10', '2025-02-10'), // dywidenda przed sprzedażą
      ...pos('BBB.PL', '2025-02-10', '2025-03-10'), // sprzedaż przed wypłatą
      ...pos('CCC.PL', '2025-02-10', '2025-02-10')], // ten sam dzień
    prices: syms.map(symbol => ({ symbol, price: 100, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
  })
  await tab(page, /Portfel/)
  const card = (name: string) => page.locator('.card', { has: page.getByRole('heading', { name: new RegExp('^' + name) }) })
  const open = card('Aktualne pozycje'), closed = card('Zamknięte pozycje')
  for (const c of [open, closed]) await expect(c.locator('[data-note="dyw-pokrycie"]')).toContainText('nie sumuj')
  for (const c of [open, closed]) await expect(c.locator('[data-note="dyw-pokrycie"]')).toContainText('na dniu wypłaty')
  const openCell = (s: string) => open.locator('tbody tr', { hasText: s }).locator('[data-col="zwrot-dywidendy"]')
  const closedCell = (s: string) => closed.locator('tbody tr', { hasText: s }).locator('td').last()
  for (const s of ['AAA', 'BBB', 'CCC']) await expect(openCell(s)).toContainText('150,00 zł')
  await expect(openCell('AAA')).toContainText('sprzed sprzedaży')
  await expect(openCell('BBB')).not.toContainText('sprzed sprzedaży')
  await expect(openCell('CCC')).toContainText('sprzed sprzedaży')
  await expect(closedCell('AAA')).toHaveText('148,50 zł')
  await expect(closedCell('BBB')).toHaveText('')
  await expect(closedCell('CCC')).toHaveText('')
})
