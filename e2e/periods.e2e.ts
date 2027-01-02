/** 11: jeden wybór okresu, rzeczywiste daty, nazwy stóp i opis odniesienia. Dane fikcyjne; plik notowań odpowiada 404. */
import { test, expect, start, acc, tx, NOW } from './helpers'

const ago = (days: number) => new Date(NOW.getTime() - days * 86400000).toISOString().slice(0, 10)
const pl = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
const A = acc(1, 'A')
const data = () => ({ accounts: [A], tx: [{ id: 1, ...tx(A.key, ago(20), 'DEPOSIT', { amount: 5000 }) }, { id: 2, ...tx(A.key, ago(5), 'INTEREST', { amount: 50 }) }] })

test('11: na pulpicie jest jeden wybór okresu; wykresy pokazują okres z rzeczywistymi datami; skrócona historia – data początkowa przy wyniku', async ({ page }) => {
  await start(page, data())
  await expect(page.getByRole('group', { name: /^Okres/ })).toHaveCount(1)
  await expect(page.locator('input[aria-label="Własny początek okresu"]')).toHaveCount(1)
  const hero = page.locator('.hero')
  await hero.getByRole('button', { name: '1T', exact: true }).click()
  const year = new Date(NOW).getFullYear()
  const labels = page.locator('[data-period-label]')
  await expect(labels).toHaveCount(2)
  for (const l of await labels.all()) await expect(l).toContainText(new RegExp(`^Okres: 1T · \\d\\d\\.\\d\\d(\\.\\d{4})?–\\d\\d\\.\\d\\d\\.${year}`))
  await expect(hero.locator('[data-period-result]')).toContainText('Wynik w okresie 1T (')
  await expect(hero.locator('[data-period-result]')).toContainText('+50,00 zł · stopa TWR +1,00%')
  // okres dłuższy niż historia: początek obcięty do pierwszej operacji, data także przy wyniku
  await hero.getByRole('button', { name: '1R', exact: true }).click()
  await expect(hero.locator('[data-result-from]')).toHaveText(`Wynik od ${pl(ago(20))} (najstarsze dane)`)
  await expect(labels.first()).toContainText(`Okres: 1R · ${pl(ago(20)).slice(0, 5)}`)
  // przyciski okresu mają cel dotyku 44 × 44 px, a wybrany jest w widocznej części wiersza
  await hero.getByRole('button', { name: 'Max', exact: true }).click()
  const row = (await hero.getByRole('group', { name: 'Okres', exact: true }).boundingBox())!
  const on = (await hero.getByRole('button', { name: 'Max', exact: true }).boundingBox())!
  expect(on.width).toBeGreaterThanOrEqual(44); expect(on.height).toBeGreaterThanOrEqual(44)
  expect(on.x).toBeGreaterThanOrEqual(row.x - 1); expect(on.x + on.width).toBeLessThanOrEqual(row.x + row.width + 1)
  // odnośnik z wykresu prowadzi do wyboru okresu
  await labels.last().getByRole('link', { name: 'zmień ›' }).click()
  await expect(hero.getByRole('group', { name: 'Okres', exact: true })).toBeInViewport()
})

test('11: nazwy – „Porównanie z indeksem”, opis odniesienia, kafelek porównania; brak notowań indeksu nie daje liczby', async ({ page }) => {
  await start(page, data())
  await expect(page.getByRole('heading', { name: 'Porównanie z indeksem' })).toBeVisible()
  await expect(page.getByText('Trend vs benchmark')).toHaveCount(0)
  await expect(page.locator('[data-bench-note]')).toContainText('S&P 500: indeks cenowy bez dywidend, przeliczony na zł po kursie NBP.')
  const tile = page.locator('[data-versus]')
  await expect(tile).toContainText('Porównanie z S&P 500')
  await expect(tile.locator('b')).toHaveText('—')
  await page.getByRole('group', { name: 'Benchmark' }).getByRole('button', { name: /WIG20/ }).click()
  await expect(page.locator('[data-bench-note]')).toContainText('WIG20TR: z dywidendami, w zł.')
  await expect(tile).toContainText('Porównanie z WIG20TR')
  await page.getByRole('group', { name: 'Benchmark' }).getByRole('button', { name: /Inflacja/ }).click()
  await expect(page.getByRole('heading', { name: 'Porównanie z inflacją' })).toBeVisible()
  await expect(page.locator('[data-bench-note]')).toContainText('odrębne odniesienie (siła nabywcza), nie indeks')
})

test('11: zmiana waluty samego wykresu jest lokalnie opisana i zostaje po przeładowaniu', async ({ page }) => {
  await start(page, data())
  await expect(page.locator('[data-ccy-note]')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'w walucie' }).selectOption('USD')
  await expect(page.locator('[data-ccy-note]')).toHaveText('Waluta USD dotyczy tylko tego wykresu; pozostałe kwoty pulpitu są w zł.')
  await page.reload()
  await expect(page.locator('[data-ccy-note]')).toContainText('Waluta USD')
})
