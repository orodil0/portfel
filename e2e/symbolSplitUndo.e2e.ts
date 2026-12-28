/** #298 i #295: ekran cofania – ustawienia w podglądzie, zmiana po podglądzie, pytanie o wpisy z dawnego rozdziału. Dane fikcyjne. */
import { test, expect, start, seed, tab, meta, read } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const op = (id: number, date: string, symbol: string, source = 'csv') => ({ id, account: 'DOM|1', date: `${date}T12:00:00.000Z`, type: 'BUY', symbol, name: symbol, quantity: 1, price: 100, currency: 'PLN', fee: 0, amount: 0, source, extId: `t${id}` })
const price = (p: number) => ({ symbol: 'ALFA~2', price: p, currency: 'PLN', asOf: '2026-03-10', source: 'ręcznie' })
const splits = { key: 'symbolSplits', value: { ALFA: { symbol: 'ALFA', parts: [{ id: 'ALFA~2', name: 'Beta Fundusz', isins: [] }], accounts: { 'DOM|1': '' }, ops: { t2: 'ALFA~2' }, at: '2026-12-26T08:00:00.000Z' } } }

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('cofnięcie: pytanie o ręczny wpis, lista ustawień i odmowa po zmianie ceny', async ({ page }) => {
      await start(page, { accounts: [account], tx: [op(1, '2026-03-05', 'ALFA'), op(2, '2026-03-06', 'ALFA'), op(3, '2026-03-07', 'ALFA~2', 'manual')], prices: [price(95)], meta: [splits, { key: 'classOverrides', value: { 'ALFA~2': { sector: 'x' } } }] })
      await tab(page, /Więcej/)
      const card = page.locator('#rozdzial-walorow')
      await card.getByRole('button', { name: 'Cofnij rozdział' }).click()
      await card.getByRole('button', { name: 'Pokaż skutek cofnięcia' }).click()
      const confirm = card.getByRole('button', { name: 'Potwierdź cofnięcie' }), choice = card.getByLabel(/^Do czego należy/)
      await expect(confirm).toBeDisabled()
      await choice.selectOption('part')
      await expect(card.locator('[data-setting="classOverrides"]')).toContainText('Zostanie usunięte: klasyfikacja')
      await expect(confirm).toBeEnabled()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      // zmiana z „drugiej karty” po podglądzie
      await seed(page, { prices: [price(96)] })
      await tab(page, /Więcej/)
      await card.getByRole('button', { name: 'Cofnij rozdział' }).click()
      await card.getByRole('button', { name: 'Pokaż skutek cofnięcia' }).click()
      await choice.selectOption('part')
      await expect(confirm).toBeEnabled()
      await page.evaluate(row => new Promise<void>(res => { const rq = indexedDB.open('portfel'); rq.onsuccess = () => { const d = rq.result, t = d.transaction('prices', 'readwrite'); t.objectStore('prices').put(row); t.oncomplete = () => { d.close(); res() } } }), price(97))
      await confirm.click()
      await expect(card.getByRole('alert')).toContainText('Dane zmieniły się od wyświetlenia podglądu')
      expect(await meta(page, 'symbolSplits')).toBeTruthy()
      await card.getByRole('button', { name: 'Pokaż skutek cofnięcia' }).click()
      await choice.selectOption('own')
      await expect(card.locator('[data-setting]')).toHaveCount(0)
      await confirm.click()
      await expect(card.locator('[data-split="ALFA"]')).toHaveCount(0)
      expect((await read(page, 'tx')).map(t => t.symbol)).toEqual(['ALFA', 'ALFA', 'ALFA~2'])
      expect((await read(page, 'prices')).map(p => p.price)).toEqual([97])
    })
  })
}
