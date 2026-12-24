/**
 * Moduł dodatkowy (interfejs HostApi): aplikacja bez modułu działa i wygląda jak dotąd, z modułem montuje jego widoki,
 * a błąd modułu nie zatrzymuje aplikacji. Modułem jest atrapa bez logiki (test/ext/stub-module). Dane fikcyjne.
 */
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, start, acc, tx, tab, saveMode, written } from './helpers'

const STUB = readFileSync(new URL('../test/ext/stub-module/module.js', import.meta.url), 'utf8')
const DATA = {
  accounts: [acc(1, 'A'), acc(2, 'B')],
  tx: [tx('Test|1', '2026-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2026-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100 }), tx('Test|2', '2026-02-01', 'DEPOSIT', { amount: 700 })],
  prices: [{ symbol: 'ABC.PL', price: 120, currency: 'PLN', asOf: '2026-12-01', source: 'ręcznie' }],
}
/** Włącza atrapę przełącznikiem deweloperskim; plik atrapy podaje test (nie ma go w zbudowanej aplikacji). */
async function withStub(page: Page, query = '', value = `./ext-stub/module.js${query}`) {
  const asked: string[] = []
  await page.route('**/ext-stub/module.js*', r => { asked.push(r.request().url()); return r.fulfill({ contentType: 'text/javascript', body: STUB }) })
  await page.addInitScript(v => localStorage.setItem('portfel:ext:dev', v), value)
  return asked
}
const events = (page: Page) => page.evaluate(() => ((globalThis as any).__extStub?.events ?? []) as string[])
const tile = (page: Page) => page.locator('[data-ext-slot="dashboardTile"]')
const view = (page: Page) => page.locator('[data-ext-slot="moreView"]')
const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name))

test('bez modułu: żadnego slotu, komunikatu, bazy modułu ani dodatkowych zapytań – pulpit i „Więcej” jak dotąd', async ({ page, net }) => {
  const requests: string[] = []
  page.on('request', r => requests.push(r.url()))
  await start(page, DATA)
  await expect(page.locator('.tiles').first()).toBeVisible()
  await tab(page, /Więcej/)
  await expect(page.getByRole('heading', { name: 'Kopia zapasowa i inne urządzenia' })).toBeVisible()
  await tab(page, /Portfel/)
  await expect(page.locator('[data-ext-slot], [data-ext-notice]')).toHaveCount(0)
  expect(await databases(page)).toEqual(['portfel'])
  expect(requests.filter(u => /ext|licen|premium/i.test(new URL(u).pathname))).toEqual([])
  expect(net.external.filter(u => !/api\.nbp\.pl|ec\.europa\.eu/.test(u))).toEqual([])
})

test('przełącznik z adresem spoza domeny aplikacji jest pomijany: nic nie jest pobierane ani uruchamiane', async ({ page, net }) => {
  await withStub(page, '', 'https://modul.example/module.js')
  await start(page, DATA)
  await expect(page.locator('.tiles').first()).toBeVisible()
  await expect(page.locator('[data-ext-slot], [data-ext-notice]')).toHaveCount(0)
  expect(net.external.filter(u => u.includes('modul.example'))).toEqual([])
  expect(await events(page)).toEqual([])
})

test('z modułem: kafelek na pulpicie dostaje dane z aplikacji i zakres pulpitu, widok w „Więcej” zapisuje we własnej bazie, zmiana danych odświeża moduł', async ({ page }) => {
  await withStub(page)
  await start(page, DATA)
  // wartość: 10 szt. × 120 zł + gotówka 4000 zł + 700 zł na drugim rachunku
  await expect(tile(page)).toContainText('zakres * · rachunki 2 · pozycje 1 · wartość 5900 zł · podatek 0 zł')
  expect((await events(page))[0]).toBe('activate 1.1.0')
  // zmiana zakresu pulpitu: slot jest sprzątany i montowany od nowa z nowym zakresem
  await page.getByRole('combobox').first().selectOption({ label: 'B' })
  await expect(tile(page)).toContainText('zakres Test|2 · rachunki 1 · pozycje 0 · wartość 700 zł')
  expect(await events(page)).toEqual(expect.arrayContaining(['unmount dashboardTile', 'mount dashboardTile Test|2']))
  // przycisk modułu otwiera jego widok w „Więcej”
  await tile(page).getByRole('button', { name: 'Otwórz widok atrapy' }).click()
  await expect(view(page)).toContainText('Atrapa (moreView)')
  await expect(view(page)).toBeInViewport()
  await expect(tile(page)).toHaveCount(0) // kafelek odmontowany razem z pulpitem
  // dane modułu: osobna baza, przetrwa przeładowanie; baza aplikacji bez zmian
  await view(page).getByRole('button', { name: 'Zapisz w danych atrapy' }).click()
  await expect(view(page).locator('[data-stub=saved]')).toHaveText('zapisano: 1')
  expect((await databases(page)).sort()).toEqual(['portfel', 'portfel-premium'])
  await page.reload()
  await tab(page, /Więcej/)
  await expect(view(page).locator('[data-stub=saved]')).toHaveText('zapisano: 1')
  // zmiana danych w aplikacji (nowa cena) dociera do modułu bez przeładowania: onChange i nowe liczby w widoku
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Ceny', exact: true }) })
  await card.getByLabel('Symbol').fill('ABC.PL')
  await card.getByLabel('Cena', { exact: true }).fill('200')
  await card.getByRole('button', { name: 'Dodaj / ustaw cenę' }).click()
  await expect(view(page)).toContainText('wartość 6700 zł')
  expect(await events(page)).toContain('change')
})

for (const [where, query] of [['przy montowaniu kafelka', '?fail=mount'], ['przy uruchomieniu', '?fail=activate']] as const)
  test(`błąd modułu ${where}: moduł wyłączony z komunikatem, pulpit i pozostałe zakładki działają`, async ({ page }) => {
    const errors: string[] = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await withStub(page, query)
    await start(page, DATA)
    const notice = page.locator('[data-ext-notice="failed"]')
    await expect(notice).toContainText('został wyłączony z powodu błędu')
    await expect(notice).toContainText('Pozostałe funkcje aplikacji działają normalnie')
    await expect(notice).toContainText('atrapa: błąd')
    await expect(tile(page)).toHaveCount(0)
    // pulpit policzony jak bez modułu
    await expect(page.locator('.toolbar-value')).toContainText('5900')
    await tab(page, /Podatek/)
    await expect(page.locator('main')).toContainText('Rok podatkowy')
    await tab(page, /Więcej/)
    await expect(page.getByRole('heading', { name: 'Kopia zapasowa i inne urządzenia' })).toBeVisible()
    await expect(view(page)).toHaveCount(0)
    await expect(page.locator('[data-ext-notice="failed"]')).toHaveCount(1)
    expect(errors.some(e => e.includes('Moduł dodatkowy wyłączony'))).toBe(true)
  })

test('błąd modułu przy sprzątaniu widoku: moduł wyłączony, przejście między zakładkami działa dalej', async ({ page }) => {
  await withStub(page, '?fail=unmount')
  await start(page, DATA)
  await expect(tile(page)).toContainText('Atrapa (dashboardTile)')
  await tab(page, /Podatek/)
  await expect(page.locator('main')).toContainText('Rok podatkowy')
  await tab(page, /Portfel/)
  await expect(page.locator('[data-ext-notice="failed"]')).toContainText('atrapa: błąd (unmount)')
  await expect(page.locator('.toolbar-value')).toContainText('5900')
  expect(await events(page)).toContain('dispose')
})

test('moduł wymagający innej wersji interfejsu: nie jest uruchamiany, w „Więcej” prośba o aktualizację, pulpit bez zmian', async ({ page }) => {
  await withStub(page, '?requires=^2.0')
  await start(page, DATA)
  await expect(page.locator('.toolbar-value')).toContainText('5900')
  await expect(page.locator('[data-ext-slot], [data-ext-notice]')).toHaveCount(0)
  await tab(page, /Więcej/)
  await expect(page.locator('[data-ext-notice="incompatible"]')).toContainText('Zaktualizuj moduł „Atrapa”')
  await expect(page.locator('[data-ext-notice="incompatible"]')).toContainText('^2.0')
  expect(await events(page)).toEqual([])
})

test('dane modułu trafiają do kopii zapasowej, a „Usuń wszystkie dane” kasuje także bazę modułu', async ({ page }) => {
  await withStub(page)
  await start(page, DATA)
  await tab(page, /Więcej/)
  await view(page).getByRole('button', { name: 'Zapisz w danych atrapy' }).click()
  await expect(view(page).locator('[data-stub=saved]')).toHaveText('zapisano: 1')
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
  expect((await written(page)).ext).toEqual({ atrapa: { licznik: 1 } })
  await page.getByRole('button', { name: 'Usuń wszystkie dane…' }).click()
  await page.locator('[data-wipe-word]').fill('USUŃ')
  await page.getByRole('button', { name: 'Usuń wszystkie dane', exact: true }).click()
  await expect(page.getByRole('button', { name: /Rozumiem|Zaczynam|Dalej|Akceptuj/ }).first()).toBeVisible()
  expect(await page.evaluate(async () => (await indexedDB.databases()).map(d => d.name))).not.toContain('portfel-premium')
})

test('z modułem (interfejs 1.1): majątek poza rachunkami trafia do modułu, a zmiana salda oszczędności go powiadamia', async ({ page }) => {
  await withStub(page)
  await start(page, { ...DATA, wealth: [{ id: 'a', kind: 'saving', type: 'konto oszczędnościowe', name: 'Konto', currency: 'PLN', balances: [{ date: '2026-01-05', amount: 1000 }] }] })
  // rachunki 5900 zł + oszczędności 1000 zł; od ręki: wolne środki 4700 zł + 1000 zł
  await expect(tile(page).locator('[data-stub=wealth]')).toHaveText('majątek netto 6900 zł · oszczędności 1 · dostępne 5700 zł')
  const before = (await events(page)).filter(e => e === 'change').length
  await tab(page, /Majątek/)
  const line = page.locator('#oszczednosci [data-saving="Konto"]')
  await line.getByRole('button', { name: 'Aktualizuj saldo' }).click()
  await line.getByLabel(/Nowe saldo/).fill('2500')
  await line.getByRole('button', { name: 'Zapisz saldo' }).click()
  await expect(page.locator('#oszczednosci [data-kpi=dostepne]')).toContainText('2500,00 zł')
  await expect.poll(async () => (await events(page)).filter(e => e === 'change').length).toBeGreaterThan(before)
  await tab(page, /Portfel/)
  await expect(tile(page).locator('[data-stub=wealth]')).toHaveText('majątek netto 8400 zł · oszczędności 1 · dostępne 7200 zł')
})
