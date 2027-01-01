/** Nagłe skoki kursu: błędny kurs można ukryć i przywrócić, podział z ostrzeżenia – cofnąć. Dane fikcyjne. */
import type { Page } from '@playwright/test'
import { test, expect, start, read, tab, localIso, acc, tx, NOW } from './helpers'

async function serve(page: Page, values: number[]) {
  const p = values.map((v, i) => [localIso(values.length - i), v] as [string, number])
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  const head = { id: 'ABC.WA', label: 'ABC', kind: 'akcja', currency: 'PLN' }
  await page.route('**/data/q/**', r => r.request().url().includes('index.json')
    ? r.fulfill(json({ updated: new Date(NOW).toISOString(), method: 2, count: 1, items: [{ ...head, last: { date: p.at(-1)![0], value: p.at(-1)![1] } }] }))
    : r.request().url().includes('ABC.WA') ? r.fulfill(json({ ...head, source: 'Yahoo', updated: localIso(0), method: 2, p })) : r.fulfill({ status: 404, body: '' }))
}
const data = () => ({ accounts: [acc(1, 'Pierwszy')], tx: [tx('Test|1', localIso(30), 'BUY', { symbol: 'ABC', name: 'ABC', quantity: 10, price: 300, amount: -3000 })] })

test('wyskok kursu: bez pytania o podział; „To błędny kurs” ukrywa, a Transakcje przywracają', async ({ page }) => {
  await serve(page, [300, 301, 75, 302])
  await start(page, data())
  const card = page.locator('#skok-kursu')
  await expect(card).toContainText('potem kurs wrócił')
  await expect(page.locator('#mozliwy-podzial')).toHaveCount(0)
  await card.getByRole('button', { name: 'To błędny kurs' }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(card).toHaveCount(0)
  await tab(page, /Transakcje/)
  await page.locator('#bledne-kursy').getByRole('button', { name: 'Przywróć kurs' }).click()
  await expect(page.locator('#bledne-kursy')).toHaveCount(0)
  await tab(page, /Pulpit/)
  await expect(card).toContainText('potem kurs wrócił')
})

test('skok bez powrotu: podział można dodać i cofnąć w Transakcjach', async ({ page }) => {
  await serve(page, [300, 301, 75, 76])
  await start(page, data())
  const hint = page.locator('#mozliwy-podzial')
  await expect(hint.getByRole('button', { name: 'To błędny kurs' })).toBeVisible()
  await expect(page.locator('#skok-kursu')).toHaveCount(0)
  await hint.getByRole('button', { name: /Dodaj podział/ }).click()
  await expect(page.getByRole('button', { name: 'Cofnij' })).toBeVisible()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: 'Cofnij podział' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(1)
})

test('podział dodany przy błędnym kursie: po poprawieniu notowań aplikacja proponuje go cofnąć', async ({ page }) => {
  await serve(page, [300, 301, 302, 303])
  const d = data()
  await start(page, { ...d, tx: [...d.tx, tx('Test|1', localIso(2), 'SPLIT', { symbol: 'ABC', name: 'ABC', quantity: 4, note: 'Podział potwierdzony z ostrzeżenia o skoku kursu (1:4)' })] })
  const row = page.locator('[data-orphan-split="ABC"]')
  await row.getByRole('button', { name: 'Cofnij podział' }).click()
  await expect(row).toHaveCount(0)
  expect(await read(page, 'tx')).toHaveLength(1)
})
