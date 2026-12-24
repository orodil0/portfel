/**
 * #106 B w przeglądarce: nadanie identyfikatorów aktywom wycenianym kwotą – migracja, kopia sprzed zmiany,
 * cofnięcie, dane po starszej wersji, kopia v2 z papierem pod tym samym symbolem, kolizja nazwy i waluty.
 */
import { test, expect, start, state, meta, read, tab, saveMode, written, seed, acc, tx, importFiles } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Rachunek z papierem'), B = acc(2, 'Rachunek z lokatą'), C = acc(3, 'Rachunek w euro', { currency: 'EUR' })
const ID = /^@[0-9A-Z]{6}$/
const amount = (value = 5000, currency = 'PLN') => ({ symbol: 'ABC', name: 'ABC', quantity: 1, price: value, currency, value, valueCurrency: currency, cost: null, category: 'Aktywo (kwota)' })
const snap = (a: { key: string; number: string }, positions: unknown[]) => ({ account: a.key, broker: 'Test', number: a.number, asOf: '2026-12-10T23:59:59', manual: true, positions })
const PRICE = { symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-12-17', source: 'ręcznie' }
/** Przykład audytora: A ma 2 × papier ABC po 100 zł, B ma aktywo kwotowe „ABC” 5 000 zł z kosztem 4 500 zł. Razem 5 200 zł. */
const example = () => ({ accounts: [A, B], snapshots: [snap(B, [amount()])], prices: [PRICE], meta: [{ key: 'reportCosts', value: { [B.key + '§ABC']: 4500 } }],
  tx: [{ id: 1, ...tx(A.key, '2026-12-01', 'DEPOSIT', { amount: 200 }) }, { id: 2, ...tx(A.key, '2026-12-02', 'BUY', { symbol: 'ABC', quantity: 2, price: 100 }) }] })
/** Poza porównaniem: znaczniki kopii tego urządzenia. */
const SKIP = ['lastBackup', 'backupPending', 'backupSnooze']
const TABLES = ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations']

const card = (page: Page) => page.locator('#aktywa-kwotowe')
const hero = (page: Page) => page.locator('.hero')
/** Krok 1 (potwierdzona kopia) i krok 2 (nadanie); zwraca treść pliku kopii sprzed zmiany. */
async function assign(page: Page, n = 1) {
  await saveMode(page, 'ok')
  await card(page).getByRole('button', { name: /1\. Pobierz kopię danych/ }).click()
  const step2 = card(page).getByRole('button', { name: /2\. Nadaj identyfikatory/ })
  await expect(step2).toBeEnabled()
  const file = await written(page)
  await step2.click()
  await expect(card(page)).toContainText(`Nadano identyfikatory: ${n}.`)
  return file
}
const priceOf = async (page: Page, symbol: string) => (await read(page, 'prices')).find(p => p.symbol === symbol)

test('przykład audytora: 5 200 zł przed nadaniem, po nadaniu, po ponownym otwarciu i po cofnięciu; papier ABC cały czas po 100 zł', async ({ page }) => {
  await start(page, example())
  await expect(hero(page)).toContainText('5200,00 zł')
  const before = await state(page, SKIP)
  await expect(card(page)).toContainText('Rachunek z lokatą')
  await expect(card(page)).toContainText('5000,00 PLN')

  const file = await assign(page)
  // kopia sprzed zmiany zawiera dokładnie dane sprzed zmiany
  for (const t of TABLES) expect(file[t], `kopia sprzed zmiany: ${t}`).toEqual(before[t])
  expect(file.settings.reportCosts).toEqual({ [B.key + '§ABC']: 4500 })

  const after = await state(page, SKIP)
  const id = (after.snapshots[0] as any).positions[0].symbol as string
  expect(id).toMatch(ID)
  expect(await meta(page, 'reportCosts')).toEqual({ [`${B.key}§${id}`]: 4500 })
  expect(await priceOf(page, 'ABC')).toMatchObject({ price: 100, currency: 'PLN' })
  expect(await priceOf(page, id)).toMatchObject({ price: 5000, currency: 'PLN' })
  expect(after.tx).toEqual(before.tx) // operacje papieru na A nietknięte
  await expect(hero(page)).toContainText('5200,00 zł')
  await expect(card(page).getByRole('button', { name: /2\. Nadaj identyfikatory/ })).toHaveCount(0)

  // ponowne otwarcie: ten sam stan i ta sama wartość
  await page.reload()
  await expect(hero(page)).toContainText('5200,00 zł')
  expect(await state(page, SKIP)).toEqual(after)

  // cofnięcie przywraca dane co do wiersza
  await card(page).getByRole('button', { name: /Cofnij aktualizację/ }).click()
  await expect(card(page)).toContainText('Cofnięto: 1.')
  expect(await meta(page, 'amountIdUndo') ?? null).toBeNull()
  expect(await state(page, [...SKIP, 'amountIdUndo'])).toEqual(before)
  await expect(hero(page)).toContainText('5200,00 zł')
})

test('przywrócenie kopii pobranej przed nadaniem odtwarza dane sprzed zmiany', async ({ page }) => {
  await start(page, example())
  const before = await state(page, [...SKIP, 'amountIdUndo'])
  const file = await assign(page)
  await tab(page, /Więcej/)
  await page.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'przed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
  const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
  await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(preview).toHaveCount(0)
  const after = await state(page, [...SKIP, 'amountIdUndo'])
  for (const t of TABLES) expect(after[t], `tabela ${t}`).toEqual(before[t])
  expect(after.meta).toEqual(before.meta)
  await tab(page, /Portfel/)
  await expect(hero(page)).toContainText('5200,00 zł')
  // aktywo znów czeka na nadanie – jak przed zmianą
  await expect(card(page).getByRole('button', { name: /1\. Pobierz kopię danych/ })).toBeVisible()
})

test('kopia v2 z papierem pod symbolem aktywa: nadanie → ponowny import CSV → cofnięcie; operacje i cena papieru bez zmian', async ({ page }) => {
  const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n' +
    '2026-12-11;Test;2;WPLATA;;;;PLN;;300;;;\n2026-12-12;Test;2;KUPNO;ABC;3;100;PLN;0;;PLABC0000017;ABC SA;\n2026-12-14;Test;2;SPRZEDAZ;ABC;1;110;PLN;0;;PLABC0000017;ABC SA;\n'
  await start(page, { accounts: [B], snapshots: [snap(B, [amount()])], prices: [PRICE], meta: [{ key: 'reportCosts', value: { [B.key + '§ABC']: 4500 } }] })
  await importFiles(page, [{ name: 'b.csv', text: CSV }])
  await expect(page.getByText(/3 nowych transakcji/)).toBeVisible()
  // stan wyjściowy z kopii v2: eksport i odtworzenie
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
  const v2 = await written(page)
  expect(v2.version).toBe(2)
  await page.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'v2.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v2)) })
  await page.locator('.card.warn', { hasText: 'Przywrócić kopię?' }).getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(page.getByText('Przywrócić kopię?')).toHaveCount(0)
  const before = await state(page, [...SKIP, 'amountIdUndo'])
  const paper = (s: typeof before) => s.tx.filter(t => t.isin).map(t => [t.type, t.symbol, t.isin, t.quantity, t.price, t.extId])
  expect(paper(before)).toEqual([['BUY', 'ABC', 'PLABC0000017', 3, 100, expect.any(String)], ['SELL', 'ABC', 'PLABC0000017', 1, 110, expect.any(String)]])

  await tab(page, /Portfel/)
  await expect(card(page).locator('.kept-ops')).toContainText('zostają przy papierze')
  await assign(page)
  const after = await state(page, SKIP)
  expect(paper(after)).toEqual(paper(before))
  expect(after.tx).toHaveLength(before.tx.length)
  expect(await priceOf(page, 'ABC'), 'cena papieru nie staje się kwotą aktywa').toMatchObject({ price: 100 })
  expect(await meta(page, 'reportCosts'), 'pod symbolem zostają operacje, więc koszt też zostaje').toEqual({ [B.key + '§ABC']: 4500 })

  // ponowny import tego samego pliku nie dodaje ani nie przepisuje operacji
  await importFiles(page, [{ name: 'b.csv', text: CSV }])
  await expect(page.getByText(/0 nowych/)).toBeVisible()
  const again = await state(page, SKIP)
  expect(paper(again)).toEqual(paper(before))
  expect(again.tx).toHaveLength(before.tx.length)
  expect(await priceOf(page, 'ABC')).toMatchObject({ price: 100 })

  await tab(page, /Portfel/)
  await card(page).getByRole('button', { name: /Cofnij aktualizację/ }).click()
  await expect(card(page)).toContainText('Cofnięto: 1.')
  expect(await state(page, [...SKIP, 'amountIdUndo'])).toEqual(before)
})

test('dane po nadaniu starszą wersją: wykaz przepisanego zakupu i przywrócenie symbolu tylko jemu', async ({ page }) => {
  const id = '@ABC123'
  await start(page, { accounts: [B], snapshots: [snap(B, [{ ...amount(), symbol: id }])], meta: [{ key: 'amountIdUndo', value: [{ account: B.key, from: 'ABC', to: id }] }],
    tx: [{ id: 1, ...tx(B.key, '2026-12-10', 'BUY', { symbol: id, quantity: 1, price: 5000, source: 'opening', extId: `opening:${B.key}:${id}` }) },
      { id: 2, ...tx(B.key, '2026-12-12', 'BUY', { symbol: id, isin: 'PLABC0000017', quantity: 2, price: 100, source: 'csv', extId: 'csv:x' }) }] })
  const list = page.locator('#operacje-pod-aktywem')
  await expect(list).toContainText('ISIN PLABC0000017')
  await expect(list.getByLabel(/Symbol papieru/)).toHaveValue('ABC')
  await list.getByRole('button', { name: 'Przywróć symbol papieru' }).click()
  await expect(card(page)).toContainText('Przywrócono symbol ABC: 1 operacja.')
  expect((await read(page, 'tx')).map(t => [t.id, t.symbol])).toEqual([[1, id], [2, 'ABC']])
  await expect(list).toHaveCount(0)
})

test('kolizja nazwy i waluty: dwa aktywa „ABC” (zł i euro) dostają różne identyfikatory z własną walutą; wspólna cena papieru ABC nietknięta', async ({ page }) => {
  await start(page, { accounts: [A, B, C], snapshots: [snap(B, [amount(5000, 'PLN')]), snap(C, [amount(1000, 'EUR')])], prices: [PRICE], meta: [{ key: 'fxFallback', value: { EUR: 4, USD: 4 } }],
    tx: [{ id: 1, ...tx(A.key, '2026-12-01', 'DEPOSIT', { amount: 200 }) }, { id: 2, ...tx(A.key, '2026-12-02', 'BUY', { symbol: 'ABC', quantity: 2, price: 100 }) }] })
  await expect(hero(page)).toContainText('9200,00 zł') // 200 + 5 000 + 1 000 € × 4
  const before = await state(page, SKIP)
  await assign(page, 2)
  const snaps = await read(page, 'snapshots')
  const idB = snaps.find(s => s.account === B.key)!.positions[0].symbol, idC = snaps.find(s => s.account === C.key)!.positions[0].symbol
  expect(idB).toMatch(ID); expect(idC).toMatch(ID); expect(idB).not.toBe(idC)
  expect(await priceOf(page, idB)).toMatchObject({ price: 5000, currency: 'PLN' })
  expect(await priceOf(page, idC)).toMatchObject({ price: 1000, currency: 'EUR' })
  expect(await priceOf(page, 'ABC')).toMatchObject({ price: 100, currency: 'PLN' })
  await expect(hero(page)).toContainText('9200,00 zł')
  await card(page).getByRole('button', { name: /Cofnij aktualizację/ }).click()
  await expect(card(page)).toContainText('Cofnięto: 2.')
  expect(await state(page, [...SKIP, 'amountIdUndo'])).toEqual(before)
  await expect(hero(page)).toContainText('9200,00 zł')
})
