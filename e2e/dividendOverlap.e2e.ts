/** Audyt #164: kwoty dywidend w tabelach aktualnych i zamkniętych pozycji pokrywają się – obie tabele to opisują, kwoty bez zmian. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

// `sale` i `pay`: data z godziną albo sam dzień (dane bez godziny)
const pos = (s: string, sale: string, pay: string) => [
  tx('Test|1', '2025-01-15', 'BUY', { symbol: s, quantity: 100, price: 100 }),
  tx('Test|1', sale.slice(0, 10), 'SELL', { symbol: s, quantity: 99, price: 100, date: sale }),
  tx('Test|1', pay.slice(0, 10), 'DIVIDEND', { symbol: s, amount: 150, date: pay }),
]

test('kolejności dywidendy i sprzedaży (także w jednym dniu): opis pokrywania w obu tabelach, kwoty bez zmian', async ({ page }) => {
  const syms = ['AAA.PL', 'BBB.PL', 'CCC.PL', 'DDD.PL', 'EEE.PL']
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 90000 }),
      ...pos('AAA.PL', '2025-03-10T10:00:00.000Z', '2025-02-10T10:00:00.000Z'), // dywidenda przed sprzedażą
      ...pos('BBB.PL', '2025-02-10T10:00:00.000Z', '2025-03-10T10:00:00.000Z'), // sprzedaż przed wypłatą
      ...pos('CCC.PL', '2025-02-10T09:00:00.000Z', '2025-02-10T15:00:00.000Z'), // ten dzień: sprzedaż, potem wypłata
      ...pos('DDD.PL', '2025-02-10T15:00:00.000Z', '2025-02-10T09:00:00.000Z'), // ten dzień: wypłata, potem sprzedaż
      ...pos('EEE.PL', '2025-02-10', '2025-02-10')], // bez godziny
    prices: syms.map(symbol => ({ symbol, price: 100, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
  })
  await tab(page, /Portfel/)
  const card = (name: string) => page.locator('.card', { has: page.getByRole('heading', { name: new RegExp('^' + name) }) })
  const open = card('Aktualne pozycje'), closed = card('Sprzedaże i wynik zrealizowany')
  for (const c of [open, closed]) await expect(c.locator('[data-note="dyw-pokrycie"]')).toHaveText('Kwoty dywidend mogą się pokrywać. Nie sumuj ich. Podział według dnia wypłaty jest przybliżony.')
  const openCell = (s: string) => open.locator('tbody tr', { hasText: s }).locator('[data-col="zwrot-dywidendy"]')
  const closedCell = (s: string) => closed.locator('tbody tr', { hasText: s }).locator('td').last()
  for (const s of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']) await expect(openCell(s)).toContainText('150,00 zł')
  for (const s of ['AAA', 'CCC', 'DDD', 'EEE']) await expect(openCell(s)).toContainText('w tym wypłaty z dnia sprzedaży lub wcześniejsze')
  await expect(openCell('BBB')).not.toContainText('w tym wypłaty')
  await expect(closedCell('AAA')).toHaveText('148,50 zł')
  for (const s of ['BBB', 'CCC', 'DDD', 'EEE']) await expect(closedCell(s)).toHaveText('')
})
