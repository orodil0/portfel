/** #310: dwie karty zapisują ustawienia, gdy baza jest zajęta – żaden wpis nie ginie. Dane fikcyjne. */
import { test, expect, start, tab, meta } from './helpers'
import type { Page } from '@playwright/test'

const account = (broker: string, label: string) => ({ key: `${broker}|1`, broker, number: '1', label, wrapper: 'Zwykły' })
const report = (broker: string, currency: string) => ({ account: `${broker}|1`, broker, number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN',
  positions: ['ALFA', 'BETA'].map(symbol => ({ symbol, name: symbol, quantity: 1, price: 100, currency, value: 100, valueCurrency: currency, cost: 90 })) })

/** Trzyma zapis do ustawień zajęty (jak długi import w innej karcie), aż do `release`. */
const hold = (page: Page) => page.evaluate(() => new Promise<void>((ready, fail) => {
  const rq = indexedDB.open('portfel')
  rq.onerror = () => fail(rq.error)
  rq.onsuccess = () => {
    const d = rq.result, t = d.transaction('meta', 'readwrite'), store = t.objectStore('meta')
    let held = true
    Object.assign(window, { release: () => { held = false } })
    const spin = () => { const r = store.get('accepted'); r.onsuccess = () => { ready(); if (held) spin() } }
    t.oncomplete = () => d.close()
    spin()
  }
}))

test('ceny rachunku wpisane w dwóch kartach zostają obie', async ({ page, context }) => {
  await start(page, { accounts: [account('DOM', 'Rachunek A'), account('BANK', 'Rachunek B')], snapshots: [report('DOM', 'PLN'), report('BANK', 'EUR')] })
  const other = await context.newPage()
  await other.goto('./')
  const fill = async (p: Page, symbol: string) => {
    await tab(p, /Więcej/)
    const box = p.locator('#niejednoznaczne-ceny')
    await box.getByLabel(`Cena ${symbol} na rachunku Rachunek A`).fill('123')
    return box.locator('tr', { has: p.getByLabel(`Cena ${symbol} na rachunku Rachunek A`) }).getByRole('button', { name: 'Zapisz' })
  }
  const first = await fill(page, 'ALFA'), second = await fill(other, 'BETA')
  await hold(page)
  await first.click()
  await second.click()
  // oba zapisy czekają w kolejce za zajętą bazą
  await page.waitForTimeout(300)
  await page.evaluate(() => (window as unknown as { release: () => void }).release())
  await expect.poll(async () => Object.keys(await meta(page, 'accountPrices') ?? {}).sort()).toEqual(['DOM|1§ALFA', 'DOM|1§BETA'])
})
