/** Historia: filtry, lista i rejestr „Do poprawy” mieszczą się w kafelkach także przy długich nazwach bez spacji. */
import { expect, test } from './helpers'
import { acc, start, tab, tx } from './helpers'

const long = 'RachunekWalutowyUSDbardzodlugaNazwaBezSpacjiKtoraNieMiesciSie_99887766'
const data = {
  accounts: [acc(111, long)],
  tx: [tx('Test|111', '2026-03-04', 'BUY', { symbol: 'VANGUARD-FTSE-ALL-WORLD-UCITS-ETF-ACCUMULATING.DE', quantity: 12345.6789, price: 12345.67 })],
  issues: [{ key: 'r:1', file: `historia_operacji_${long}.csv`, broker: 'mBank', account: 'Test|111', at: '2026-12-01T10:00:00.000Z', status: 'open', level: 'warning', where: 'wiersz 2', raw: `2026-03-04;BUY;${long};100`, reason: 'powód' }],
}

for (const width of [1440, 1030, 900, 390, 320]) test(`nic nie wystaje z kafelków przy szerokości ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await start(page, data)
  await tab(page, /Historia/)
  if (width < 1024) await page.locator('#tx-filtry > summary').click()
  await page.getByLabel('Rachunek', { exact: true }).first().selectOption('Test|111')
  await expect(page.locator('#tx-chipy')).toBeVisible()
  const over = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.card, #tx-chipy, .hist-side')]
    .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => `${el.id || el.className}: ${el.scrollWidth - el.clientWidth}`))
  expect(over).toEqual([])
})
