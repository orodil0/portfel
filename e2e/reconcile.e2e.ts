/**
 * #71 (T02) w przeglądarce: rachunek dodany ręcznie (9500 zł pozostałych aktywów + 5 szt. ABC po 100 zł = 10 000 zł) i CSV innej instytucji
 * z tym samym funduszem. Przed zapisem widać porównanie wycen; dopisanie z bilansem zostawia 10 000 zł; samo powiązanie da się cofnąć
 * z zachowaniem późniejszych korekt. Sprawdzane są zapisane dane i ekran po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, state, meta, importFiles, tab, acc, tx, read } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Mój rachunek')
const REST = '@RESZTA'
const pos = (symbol: string, name: string, quantity: number, price: number, extra: Record<string, unknown> = {}) => ({ symbol, name, quantity, price, currency: 'PLN', value: quantity * price, valueCurrency: 'PLN', cost: null, ...extra })
const SNAP = { account: A.key, broker: 'Test', number: '1', asOf: '2026-01-01T23:59:59', manual: true,
  positions: [pos(REST, 'Pozostałe aktywa – opis właściciela', 1, 9500, { category: 'Aktywo (kwota)' }), pos('ABC', 'Fundusz ABC', 5, 100)] }
const PRICES = [{ symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-01-01', source: 'ręcznie' }, { symbol: REST, price: 9500, currency: 'PLN', asOf: '2026-01-01', source: 'ręcznie' }]
const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n2026-01-01;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const seedT02 = (page: Page) => start(page, { accounts: [A], snapshots: [SNAP], prices: PRICES })

/** Wartość portfela na pulpicie po ponownym otwarciu aplikacji. */
async function hero(page: Page, value: string) {
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  await tab(page, /Pulpit/) // przeładowanie zostaje w bieżącym widoku
  await expect(page.locator('.hero .big')).toHaveText(value)
}
const card = (page: Page) => page.locator('.held').first()

test('T02: przed zapisem karta pokazuje obie wyceny i kwotę czasowo wyłączoną z sumy; podgląd i anulowanie nie zmieniają danych', async ({ page }) => {
  await seedT02(page)
  await hero(page, '10 000,00 zł')
  const before = await state(page)
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  const table = card(page).locator('[data-preview]')
  await expect(table).toContainText('dziś: 10 000,00 zł')
  await expect(table.locator('[data-choice="separate"]')).toContainText('10 500,00 zł')
  await expect(table.locator('[data-choice="separate"]')).toContainText('+500,00 zł względem dziś')
  const joined = table.locator(`[data-choice="${A.key}"]`)
  await expect(joined).toContainText('10 000,00 zł')
  await expect(joined).toContainText('bez bilansu: 500,00 zł, bo 9500,00 zł z ręcznego stanu czasowo wypada z sumy')
  expect(await state(page)).toEqual(before)
  await card(page).getByRole('button', { name: /Anuluj/ }).click()
  expect(await state(page)).toEqual(before)
  await hero(page, '10 000,00 zł')
})

test('T02: dopisanie do ręcznego rachunku z bilansem – 10 000 zł od razu i po przeładowaniu, 5 sztuk, ponowny import bez zmian; cofnięcie powiązania przywraca stan sprzed importu', async ({ page }) => {
  await seedT02(page)
  const before = await state(page)
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await card(page).locator('select').selectOption(A.key)
  await expect(card(page).getByRole('checkbox', { name: /utwórz bilans otwarcia/ })).toBeChecked()
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/2 nowych transakcji.*dopisano do: Mój rachunek.*uzupełniono bilansem otwarcia/)).toBeVisible()
  const rows = await read(page, 'tx')
  expect(rows.map(t => [t.account, t.source, t.type, t.symbol ?? null, t.origin ?? null]).sort()).toEqual([
    [A.key, 'csv', 'BUY', 'ABC', 'Fundusz|B'], [A.key, 'csv', 'DEPOSIT', null, 'Fundusz|B'], [A.key, 'opening', 'BUY', REST, null]].sort())
  expect(await meta(page, 'accountAliases')).toEqual({ 'Fundusz|B': A.key })
  await hero(page, '10 000,00 zł')
  // ponowny import: bez pytania, bez nowych wpisów, suma bez zmian
  const linked = await state(page)
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await expect(page.getByText(/0 nowych transakcji/)).toBeVisible()
  expect((await state(page)).tx).toEqual(linked.tx)
  await hero(page, '10 000,00 zł')
  // cofnięcie samego powiązania
  await tab(page, /Więcej/)
  await page.locator('#dopisane-pliki summary').click()
  const link = page.locator('[data-link="Fundusz|B"]')
  await expect(link).toContainText('Operacji dodanych wyłącznie przez ten plik: 2')
  await link.getByRole('button', { name: /Cofnij dopisanie…/ }).click()
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 000,00 zł, po cofnięciu 10 000,00 zł.')
  await link.getByRole('button', { name: 'Cofnij dopisanie', exact: true }).click()
  await expect(page.getByText(/Cofnięto dopisanie Fundusz B.*usunięto 2 operacji z pliku i bilans otwarcia/)).toBeVisible()
  const after = await state(page)
  expect(after.tx).toEqual([])
  expect(after.snapshots).toEqual(before.snapshots) // ręczny stan z opisami bez zmian
  expect(after.prices).toEqual(before.prices)
  expect(await meta(page, 'accountAliases')).toEqual({})
  await hero(page, '10 000,00 zł')
  // następny import znów pyta
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await expect(card(page).locator('[data-preview]')).toContainText('10 500,00 zł')
})

test('T02: wybór „osobny rachunek” – 10 500 zł po przeładowaniu, bez powiązania do cofnięcia', async ({ page }) => {
  await seedT02(page)
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/2 nowych transakcji/)).toBeVisible()
  expect((await read(page, 'tx')).every(t => t.account === 'Fundusz|B' && !t.origin)).toBe(true)
  await hero(page, '10 500,00 zł')
  await tab(page, /Więcej/)
  await expect(page.locator('#dopisane-pliki')).toHaveCount(0)
})

test('T02: cofnięcie powiązania zachowuje późniejszą ręczną operację na tym rachunku i jej wpływ na sumę (także po przeładowaniu)', async ({ page }) => {
  await seedT02(page)
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await card(page).locator('select').selectOption(A.key)
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/uzupełniono bilansem otwarcia/)).toBeVisible()
  // późniejsza niezależna korekta: ręczna wpłata 200 zł na ten sam rachunek (zapisana jak z formularza)
  await page.evaluate(row => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => { const d = rq.result, t = d.transaction('tx', 'readwrite'); t.objectStore('tx').add(row); t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error) }
  }), { ...tx(A.key, '2026-01-02', 'DEPOSIT', { amount: 200, note: 'późniejsza korekta' }), source: 'manual' })
  await hero(page, '10 200,00 zł')
  await tab(page, /Więcej/)
  await page.locator('#dopisane-pliki summary').click()
  const link = page.locator('[data-link="Fundusz|B"]')
  await link.getByRole('button', { name: /Cofnij dopisanie…/ }).click()
  await expect(link).toContainText('zostaje 1 innych operacji')
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 200,00 zł, po cofnięciu 10 200,00 zł.')
  await link.getByRole('button', { name: 'Cofnij dopisanie', exact: true }).click()
  await expect(page.getByText(/Cofnięto dopisanie/)).toBeVisible()
  const left = await read(page, 'tx')
  expect(left.filter(t => t.source === 'csv')).toEqual([])
  expect(left.filter(t => t.source === 'manual').map(t => [t.amount, t.note])).toEqual([[200, 'późniejsza korekta']])
  expect(left.filter(t => t.source === 'opening').map(t => [t.symbol, t.quantity]).sort()).toEqual([[REST, 1], ['ABC', 5]].sort())
  await hero(page, '10 200,00 zł')
})
