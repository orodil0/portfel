/** #314: Pulpit ostrzega, gdy stan rachunku jest starszy niż wczytany raport. Dane fikcyjne. */
import { test, expect, start } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const snapshot = { account: 'DOM|1', broker: 'DOM', number: '1', asOf: '2026-02-08T12:00:00.000Z', cash: 0, cashCurrency: 'PLN',
  positions: [{ symbol: 'ALFA', isin: 'DE0000000001', name: 'ALFA', quantity: 1, price: 300, currency: 'PLN', value: 300, valueCurrency: 'PLN', cost: 200 }] }
const journal = { seq: 1, entries: [{ id: 'i1', at: '2026-04-09T10:00:00.000Z', file: 'raport.pdf', print: 'x', broker: 'DOM', accounts: ['DOM|1'], added: 0, same: 0 }] }
const registry = { ALFA: [{ field: 'isin', value: 'DE0000000001', broker: 'DOM', from: 'raport', day: '2026-04-08', imports: ['i1'] }] }

test('ostrzeżenie o starszym stanie rachunku', async ({ page }) => {
  await start(page, { accounts: [account], snapshots: [snapshot], meta: [{ key: 'importJournal', value: journal }, { key: 'instruments', value: registry }] })
  const note = page.locator('#stan-starszy-niz-raport')
  await expect(note).toContainText('Rachunek próbny')
  await expect(note).toContainText('wczytaj ponownie raport')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
