/** #106 B w przeglądarce: przeniesienie aktywa wycenianego kwotą z ręcznego stanu rachunku do nieruchomości – podgląd skutku, rezygnacja, zapis, cofnięcie. Dane fikcyjne. */
import { test, expect, start, read, tab, acc, tx } from './helpers'

const A = acc(1, 'Rachunek ręczny'), ID = '@AB12CD'
const flat = { symbol: ID, name: 'Mieszkanie w stanie rachunku', quantity: 1, price: 300000, currency: 'PLN', value: 300000, valueCurrency: 'PLN', cost: null, category: 'Aktywo (kwota)' }
const paper = { symbol: 'ABC', name: 'ABC', quantity: 10, price: 50, currency: 'PLN', value: 500, valueCurrency: 'PLN', cost: 400 }
const snap = (positions: unknown[]) => ({ account: A.key, broker: 'Test', number: '1', asOf: '2026-12-10T23:59:59', manual: true, positions })
const data = (extra: object = {}) => ({ accounts: [A], snapshots: [snap([flat, paper])], meta: [{ key: 'reportCosts', value: { [`${A.key}§${ID}`]: 260000 } }, { key: 'reportDates', value: { [`${A.key}§${ID}`]: '2020-03-01' } }], ...extra })

test.beforeEach(async ({ page }) => { await page.route('**/data/nieruchomosci.json', r => r.fulfill({ status: 404, body: '' })) })

test('podgląd skutku, rezygnacja bez zmian, przeniesienie i cofnięcie przez poprzedni stan rachunku', async ({ page }) => {
  await start(page, data())
  await expect(page.locator('.hero')).toContainText('300 500,00 zł')
  await tab(page, /Majątek/)
  const card = page.locator('#nieruchomosci'), row = card.locator('[data-account-asset="Mieszkanie w stanie rachunku"]')
  await expect(row).toContainText('rachunek Rachunek ręczny')
  await expect(row).toContainText('300 000,00 zł')

  // podgląd przed zapisem; rezygnacja nie zmienia danych
  await row.getByRole('button', { name: 'Przenieś do nieruchomości…' }).click()
  const form = row.locator('[data-property-form]'), preview = form.locator('[data-move-preview]')
  await expect(form.getByLabel('Nazwa')).toHaveValue('Mieszkanie w stanie rachunku')
  await expect(form.getByLabel(/Cena zakupu/)).toHaveValue('260000') // koszt wpisany przy pozycji
  await expect(form.getByLabel('Dzień zakupu')).toHaveValue('2020-03-01')
  await expect(preview).toContainText('Z rachunku „Rachunek ręczny” zniknie pozycja „Mieszkanie w stanie rachunku” o kwocie 300 000,00 zł (stan na 10.12.2026)')
  await expect(preview).toContainText('Wartość portfela inwestycji spadnie o tę kwotę')
  await expect(preview).toContainText('40 000,00 zł ponad koszt')
  await expect(preview).toContainText('wycena ręczna na 10.12.2026')
  await form.getByLabel(/Twój udział/).fill('50')
  await expect(preview).toContainText('dla całej nieruchomości 600 000,00 zł przy udziale 50%')
  await form.getByRole('button', { name: 'Zrezygnuj' }).click()
  await expect(form).toHaveCount(0)
  expect(await read(page, 'wealth')).toEqual([])
  expect((await read(page, 'snapshots'))[0]).toEqual(snap([flat, paper]))

  // przeniesienie
  await row.getByRole('button', { name: 'Przenieś do nieruchomości…' }).click()
  await form.getByLabel('Miasto').selectOption('Kraków')
  await form.getByRole('button', { name: 'Przenieś do nieruchomości' }).click()
  await expect(card.locator('[data-account-assets]')).toHaveCount(0)
  const line = card.locator('[data-property="Mieszkanie w stanie rachunku"]')
  await expect(line).toContainText('300 000,00 zł')
  await expect(line.locator('[data-how]')).toContainText('wycena ręczna')
  await expect(line).toContainText('wynik: 40 000,00 zł')
  const [w] = await read(page, 'wealth')
  expect(w).toMatchObject({ kind: 'property', city: 'Kraków', price: 260000, bought: '2020-03-01', share: 100, valuations: [{ date: '2026-12-10', amount: 300000 }], rent: [] })
  const [s] = await read(page, 'snapshots')
  expect(s.positions).toEqual([paper])
  expect(s.previous).toEqual(snap([flat, paper]))
  await tab(page, /Pulpit/)
  await expect(page.locator('.hero')).toContainText('500,00 zł')
  await expect(page.locator('.hero')).not.toContainText('300 500,00 zł')

  // cofnięcie po stronie rachunku: „Przywróć poprzedni” w ręcznym stanie rachunku
  await page.reload()
  await tab(page, /Więcej/)
  await page.locator('#rachunki').getByRole('button', { name: /Stan/ }).first().click()
  await page.getByRole('button', { name: /Przywróć poprzedni/ }).click()
  await expect.poll(async () => (await read(page, 'snapshots'))[0].positions.length).toBe(2)
  await tab(page, /Majątek/)
  await expect(page.locator('#nieruchomosci [data-account-asset="Mieszkanie w stanie rachunku"]')).toBeVisible()
})

test('pozycja z operacjami pod identyfikatorem jest pokazana z powodem i bez przycisku; papier w sztukach nie jest proponowany', async ({ page }) => {
  await start(page, data({ tx: [{ id: 1, ...tx(A.key, '2026-12-01', 'BUY', { symbol: ID, quantity: 1, price: 300000, source: 'opening', extId: `opening:${A.key}:${ID}` }) }] }))
  await tab(page, /Majątek/)
  const rows = page.locator('#nieruchomosci [data-account-asset]')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Nie da się przenieść: pod tym aktywem są operacje albo bilans otwarcia')
  await expect(rows.getByRole('button')).toHaveCount(0)
})

test('bez aktywów wycenianych kwotą karta nie pokazuje sekcji przeniesienia', async ({ page }) => {
  await start(page, { accounts: [A], snapshots: [snap([paper])] })
  await tab(page, /Majątek/)
  await expect(page.locator('#nieruchomosci')).toContainText('Brak wpisów')
  await expect(page.locator('#nieruchomosci [data-account-assets]')).toHaveCount(0)
})
