/** 13b: ranking „Wpływ na wynik (zł)” liczony z operacji okresu; suma zgadza się z wynikiem okresu. Dane i notowania fikcyjne. */
import { test, expect, start, tab, acc, tx, NOW } from './helpers'

const ago = (days: number) => new Date(NOW.getTime() - days * 86400000).toISOString().slice(0, 10)
const A = acc(1, 'A')
/** Notowania schodkowe: cena obowiązuje od podanego dnia (dni wstecz), punkt na każdy dzień. */
const steps = (id: string, label: string, s: [number, number][]) => {
  const points: { date: string; value: number }[] = []
  for (let d = 400; d >= 0; d--) { const v = [...s].reverse().find(([from]) => d <= from)?.[1]; if (v !== undefined) points.push({ date: ago(d), value: v }) }
  return { key: 'feed:' + id, value: { id, label, currency: 'PLN', unit: 'price', points, source: 'test', fetchedAt: new Date(NOW).toISOString(), method: 2, feedUpdated: 'test' } }
}
const data = () => ({
  accounts: [A],
  tx: [
    { id: 1, ...tx(A.key, ago(400), 'DEPOSIT', { amount: 10000 }) },
    { id: 2, ...tx(A.key, ago(390), 'BUY', { symbol: 'XXX.PL', quantity: 10, price: 100 }) },
    { id: 3, ...tx(A.key, ago(20), 'BUY', { symbol: 'XXX.PL', quantity: 10, price: 120, fee: 5 }) },
    { id: 4, ...tx(A.key, ago(10), 'SELL', { symbol: 'XXX.PL', quantity: 5, price: 130, fee: 3 }) },
    { id: 5, ...tx(A.key, ago(15), 'BUY', { symbol: 'YYY.PL', quantity: 10, price: 50 }) },
    { id: 6, ...tx(A.key, ago(8), 'SELL', { symbol: 'YYY.PL', quantity: 10, price: 45 }) },
    { id: 7, ...tx(A.key, ago(5), 'FEE', { amount: -12 }) },
  ],
  prices: [{ symbol: 'XXX.PL', price: 125, currency: 'PLN', asOf: new Date(NOW).toISOString(), source: 'ręcznie' }],
  meta: [
    { key: 'feedIndex', value: { updated: 'test', count: 2, items: [{ id: 'XXX.WA', label: 'XXX', ticker: 'XXX' }, { id: 'YYY.WA', label: 'YYY', ticker: 'YYY' }] } },
    steps('XXX.WA', 'XXX', [[400, 100], [40, 110], [20, 120], [10, 125]]),
    steps('YYY.WA', 'YYY', [[400, 50], [8, 45]]),
  ],
})

test('13b: przełącznik „Wpływ na wynik (zł)” – dokupienie i częściowa sprzedaż, walor sprzedany w całości zostaje, suma = wynik w okresie', async ({ page }) => {
  await start(page, data())
  const hero = page.locator('.hero')
  await hero.getByRole('button', { name: '1M', exact: true }).click()
  await expect(hero.locator('[data-period-gain]')).toHaveText('+155,00 zł')
  await tab(page, /Analizy/)
  const card = page.locator('#ranking')
  await card.getByRole('button', { name: 'Wpływ na wynik (zł)' }).click()
  // XXX: 15 × 125 − 10 × 110 − 1205 + 647 = +217; YYY kupione i sprzedane w okresie: −50
  const x = card.locator('[data-impact="XXX.PL"]'), y = card.locator('[data-impact="YYY.PL"]')
  await expect(x.locator('b').last()).toHaveText('+217,00 zł')
  await expect(x).toContainText('wartość 1100,00 zł → 1875,00 zł · zakupy 1205,00 zł · sprzedaże 647,00 zł')
  await expect(y.locator('b').last()).toHaveText('−50,00 zł')
  await expect(y).toContainText('kupione i sprzedane w okresie')
  await expect(card.locator('[data-impact-sum]')).toHaveText('walory z notowaniami +167,00 zł + opłaty, odsetki i inne operacje gotówkowe −12,00 zł = wynik w okresie +155,00 zł')
  // wybór miary zostaje po przeładowaniu
  await page.reload()
  await tab(page, /Analizy/)
  await expect(page.locator('#ranking').getByRole('button', { name: 'Wpływ na wynik (zł)' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#ranking [data-impact="XXX.PL"] b').last()).toHaveText('+217,00 zł')
  await page.locator('#ranking').getByRole('button', { name: 'Stopa zwrotu' }).click()
  await expect(page.locator('#ranking [data-impact-list]')).toHaveCount(0)
})
