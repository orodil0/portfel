/** 09: wartość, jej zmiana i wynik – nazwy z docs/slownik-miar.md, procent przy wyniku, rozkład z groszami. Dane fikcyjne. */
import { test, expect, start, acc, tx, NOW } from './helpers'

const ago = (days: number) => new Date(NOW.getTime() - days * 86400000).toISOString().slice(0, 10)
const data = () => ({
  accounts: [acc(1, 'A'), acc(2, 'B')],
  tx: [tx('Test|1', ago(400), 'DEPOSIT', { amount: 10000 }), tx('Test|1', ago(10), 'DEPOSIT', { amount: 1000 }), tx('Test|1', ago(5), 'FEE', { amount: -41.64 })],
  snapshots: [{ account: 'Test|2', broker: 'Test', number: '2', asOf: `${ago(3)}T12:00:00.000Z`, cash: 12000, positions: [], manual: true }],
})
const num = (s: string) => Number(s.replace(/[^\d,−-]/g, '').replace('−', '-').replace(',', '.'))

test('09: karta główna – zakres wartości, część objęta wynikiem i wynik okresu z procentem; saldo rośnie przy stracie', async ({ page }) => {
  await start(page, data())
  const hero = page.locator('.hero')
  await expect(hero.locator('[data-value-label]')).toHaveText('Wartość · 2 rachunki')
  await expect(hero.locator('[data-value]')).toHaveText('22 958,36 zł')
  await expect(hero.locator('[data-tracked]')).toHaveText('objęte wynikiem 10 958,36 zł (1 z 2) · bez historii wpłat 12 000,00 zł · Uzupełnij wpłaty ›')
  // procent stoi przy wyniku, nie przy wartości
  await expect(hero.locator('.row').first()).not.toContainText('%')
  await hero.getByRole('button', { name: '1M', exact: true }).click()
  const line = hero.locator('[data-period-result]')
  await expect(line).toContainText(/^Wynik w okresie 1M \(\d\d\.\d\d(\.\d{4})?–\d\d\.\d\d\.\d{4}\): −41,64 zł · stopa TWR −0,\d\d%/)
  // zdanie rozkładu: wzrost salda tłumaczą wpłaty, suma składników = zmiana co do grosza
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) })
  const split = card.locator('[data-value-split]')
  await expect(split).toContainText('wpłaty netto w okresie +1000,00 zł + wynik −41,64 zł')
  const text = await split.innerText()
  const [change, ...parts] = [...text.split('·')[1].matchAll(/[+−]?\d[\d\s ]*,\d\d/g)].map(x => num(x[0]))
  expect(change).toBeGreaterThan(0)
  expect(Math.abs(change - parts.reduce((s, v) => s + v, 0))).toBeLessThan(0.005)
  // kafelek „Zysk” z podpisem „od początku”
  const tile = page.locator('.tiles .kpi').first()
  await expect(tile).toContainText('Zysk')
  await expect(tile).not.toContainText('Zysk od początku')
  await expect(tile).toContainText(/od początku · (stopa roczna [+−]?\d|rozbicie)/)
  // po przeładowaniu to samo
  await page.reload()
  await expect(page.locator('.hero [data-tracked]')).toContainText('(1 z 2)')
})

test('09: jeden rachunek – nazwa rachunku; sam rachunek bez historii – wynik niedostępny, bez procentu', async ({ page }) => {
  await start(page, data())
  const pick = page.getByRole('combobox').first()
  await pick.selectOption({ label: 'A' })
  const hero = page.locator('.hero')
  await expect(hero.locator('[data-value-label]')).toHaveText('Wartość · A')
  await expect(hero.locator('[data-tracked]')).toHaveCount(0)
  await pick.selectOption({ label: 'B' })
  await expect(hero.locator('[data-value-label]')).toHaveText('Wartość · B')
  await expect(hero.locator('[data-period-result]')).toHaveText('Wynik niedostępny: brak historii wpłat')
  await expect(hero).not.toContainText('%')
  await hero.getByRole('link', { name: 'Uzupełnij wpłaty ›' }).click()
  await expect(page.locator('#wplaty-bez-historii')).toBeVisible()
  // rząd „Wynik od początku”: kwota nazywa się „Wartość objęta wynikiem”, gdy część rachunków nie ma historii wpłat
  await pick.selectOption({ index: 0 })
  await expect(page.locator('#wynik [data-result-value]')).toHaveText('Wartość objęta wynikiem')
})
