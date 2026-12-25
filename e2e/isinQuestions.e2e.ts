/** #68: pytanie o dwa ISIN pod jednym symbolem – klawiatura, 390 px i komputer. */
import { test, expect, start, tab } from './helpers'

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('karta pyta, odpowiada się z klawiatury i odpowiedź da się zmienić', async ({ page }) => {
      await start(page, {})
      await page.evaluate(() => new Promise<void>((res, rej) => {
        const rq = indexedDB.open('portfel')
        rq.onsuccess = () => {
          const d = rq.result, t = d.transaction('meta', 'readwrite')
          const fact = (value: string, day: string) => ({ field: 'isin', value, broker: 'PKO', from: 'raport', day, imports: ['i1'] })
          t.objectStore('meta').put({ key: 'instruments', value: { ALFA: [fact('IE0000000001', '2026-01-10'), fact('IE0000000002', '2026-02-10')] } })
          t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error)
        }
      }))
      await page.reload()
      await tab(page, /Więcej/)
      const card = page.locator('#pytanie-o-isin')
      await expect(card).toContainText('w plikach domu PKO')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.getByRole('button', { name: 'To dwa różne papiery' }).focus()
      await page.keyboard.press('Enter')
      await expect(card).toHaveCount(0)
      const done = page.locator('#odpowiedzi-o-isin')
      await done.locator('summary').click()
      await expect(done).toContainText('dwa różne papiery')
      await done.getByRole('button', { name: 'Zmień: to ten sam papier' }).click()
      await expect(done).toContainText('ALFA: ten sam papier')
    })
  })
}
