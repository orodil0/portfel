/** Audyt #93 (po #150): okres „Max” dla samej gotówki i rachunku z raportów – bez notowań. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

test('„Max” bez notowań: A (wpłata 2000 z 1.06.2026) + B (wycena 1000 i wpłata 1000 z 1.02.2025, stan 1100) – początek 1.02.2025, koniec 3100, wynik 100 po potwierdzeniu wpłat', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'A'), acc(2, 'B')],
    tx: [tx('Test|1', '2026-06-01', 'DEPOSIT', { amount: 2000 })],
    snapshots: [{ account: 'Test|2', broker: 'Test', number: '2', asOf: '2026-12-10T12:00:00.000Z', cash: 1100, positions: [], manual: true }],
    valuations: [{ account: 'Test|2', date: '2025-02-01', cash: 1000, instruments: 0, foreign: 0, total: 1000, source: 'raport' }],
    meta: [{ key: 'capitalFlows', value: { 'Test|2': [{ mode: 'day', when: '2025-02-01', amount: 1000 }] } }],
  })
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) })
  await page.locator('.hero').getByRole('button', { name: 'Max' }).click()
  // przed potwierdzeniem wpłat: pełna wartość od pierwszej wyceny, zmiana wyceny B poza wynikiem
  await expect(card).toContainText('3100,00 zł · Zmiana wartości +2100,00 zł = wpłaty netto w okresie +2000,00 zł + zmiana stanu bez historii wpłat +100,00 zł')
  await expect(card).not.toContainText('Za mało danych')
  await expect(card).toContainText('2025') // oś czasu sięga 2025 r.
  // po potwierdzeniu kompletności wpłat rachunek B wchodzi do wyniku: wynik 100 zł
  // potwierdzenie jest przy wyniku (Analizy), wykres wartości na Pulpicie
  await tab(page, /Analizy/)
  await page.getByRole('button', { name: /Potwierdzam: to wszystkie wpłaty i wypłaty/ }).click()
  await tab(page, /Pulpit/)
  await expect(card).toContainText('3100,00 zł · Zmiana wartości +2100,00 zł = wpłaty netto w okresie +2000,00 zł + wynik +100,00 zł')
  // sam rachunek A (tylko gotówka): wykres od wpłaty, a nie „Za mało danych”
  const pick = page.getByRole('combobox').first()
  await pick.selectOption({ label: 'A' })
  await expect(card).toContainText('2000,00 zł')
  await expect(card).not.toContainText('Za mało danych')
  // sam rachunek B
  await pick.selectOption({ label: 'B' })
  await expect(card).toContainText('1100,00 zł · Zmiana wartości +100,00 zł')
})

/** #93 (weryfikacja f73a015): przykład A+B z poprzedniego testu jako dane wyjściowe. */
const baseData = (extra: Record<string, unknown>[] = []) => ({
  accounts: [acc(1, 'A'), acc(2, 'B')],
  tx: [tx('Test|1', '2026-06-01', 'DEPOSIT', { amount: 2000 }), ...extra],
  snapshots: [{ account: 'Test|2', broker: 'Test', number: '2', asOf: '2026-12-10T12:00:00.000Z', cash: 1100, positions: [], manual: true }],
  valuations: [{ account: 'Test|2', date: '2025-02-01', cash: 1000, instruments: 0, foreign: 0, total: 1000, source: 'raport' }],
  meta: [{ key: 'capitalFlows', value: { 'Test|2': [{ mode: 'day', when: '2025-02-01', amount: 1000 }] } }],
})
const trend = (page: import('@playwright/test').Page) => page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) })
/** Wykres „Max” po ponownym otwarciu aplikacji: rysunek i podpis karty. */
async function maxChart(page: import('@playwright/test').Page) {
  await page.reload()
  const card = trend(page)
  await page.locator('.hero').getByRole('button', { name: 'Max' }).click()
  await expect(card.locator('svg').first()).toBeVisible()
  // karta gotowa: okres „Max” ustawiony i zdanie rozkładu policzone (po wczytaniu notowań)
  await expect(card.locator('[data-period-label]')).toContainText('Okres: Max')
  await expect(card.locator('[data-value-split]')).toContainText('Zmiana wartości')
  return { svg: await card.locator('svg').first().innerHTML(), text: await card.innerText() }
}

test('#93: pozycja kupiona i sprzedana tego samego dnia bez notowań nie zmienia wykresu „Max” – rysunek i podpisy identyczne jak bez niej, także po przeładowaniu', async ({ page }) => {
  await start(page, baseData())
  const before = await maxChart(page)
  expect(before.text).toContain('3100,00 zł · Zmiana wartości +2100,00 zł')
  expect(before.text).toContain('2025')
  await start(page, { tx: [{ id: 101, ...tx('Test|1', '2026-06-02', 'BUY', { symbol: 'ABC', quantity: 1, price: 100 }) }, { id: 102, ...tx('Test|1', '2026-06-02', 'SELL', { symbol: 'ABC', quantity: 1, price: 100 }) }] })
  const after = await maxChart(page)
  expect(after.text).not.toContain('Za mało danych')
  expect(after.svg).toBe(before.svg)
  expect(after.text).toBe(before.text)
  await expect(trend(page).locator('[data-unquoted]')).toHaveCount(0)
})

test('#93: pozycja otwarta bez notowań – wykres „Max” nadal od 1.02.2025, okres bez ceny wskazany osobno, papier liczony po koszcie, a nie jako zero', async ({ page }) => {
  await start(page, baseData([{ id: 101, ...tx('Test|1', '2026-06-02', 'BUY', { symbol: 'ABC', quantity: 1, price: 100 }) }]))
  const chart = await maxChart(page)
  expect(chart.text).not.toContain('Za mało danych')
  expect(chart.text).toContain('2025')
  const note = trend(page).locator('[data-unquoted="2026-06-02"]')
  await expect(note).toContainText('Od 02.06.2026 w portfelu są papiery bez notowań historycznych (ABC)')
  await expect(note).toContainText('nigdy zero')
  // gotówka 1900 + papier po koszcie 100 + rachunek B 1100: brak ceny nie obniża wartości
  await expect(trend(page)).toContainText('Szacunek po koszcie 3100,00 zł (w tym 100,00 zł bez ceny) · Zmiana wartości +2100,00 zł')
})
