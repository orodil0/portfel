/** Majątek netto M3: nieruchomości w przeglądarce – wycena z pliku cen NBP, wycena ręczna, najem, kredyt z zabezpieczeniem. Dane fikcyjne. */
import type { Page } from '@playwright/test'
import { test, expect, start, read, tab, localIso } from './helpers'

const iso = localIso
const quarterOf = (day: string) => `${day.slice(0, 4)}Q${Math.floor((+day.slice(5, 7) - 1) / 3) + 1}`
/** Kwartały od 12 wstecz do poprzedniego; ceny 10 000 zł/m² do kwartału zakupu włącznie, potem 12 000 zł/m². */
function index(boughtQ: string) {
  const quarters: string[] = []
  const now = iso(0)
  let y = +now.slice(0, 4), q = Math.floor((+now.slice(5, 7) - 1) / 3) + 1
  for (let i = 0; i < 12; i++) { if (--q < 1) { q = 4; y-- } quarters.unshift(`${y}Q${q}`) }
  const series = quarters.map(x => (x <= boughtQ ? 10_000 : 12_000))
  return { source: 'dane testowe', updated: iso(0), quarters, cities: { Kraków: series, Warszawa: series.map(x => x * 1.2) } }
}
const serve = (page: Page, body: unknown | null) => page.route('**/data/nieruchomosci.json', r => body === null ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }))

test('nieruchomość: szacunek z cen NBP, wycena ręczna wygrywa, najem z ryczałtem, LTV z kredytu', async ({ page }) => {
  const bought = iso(500)
  await serve(page, index(quarterOf(bought)))
  await start(page)
  await tab(page, /Majątek/)
  const card = page.locator('#nieruchomosci')
  await card.getByRole('button', { name: '+ Dodaj nieruchomość' }).click()
  const form = card.locator('[data-property-form]')
  await form.getByLabel('Nazwa').fill('Mieszkanie testowe')
  await form.getByLabel('Miasto').selectOption('Kraków')
  await form.getByLabel(/Cena zakupu/).fill('500000')
  await form.getByLabel('Dzień zakupu').fill(bought)
  await form.getByLabel(/Koszty zakupu/).fill('20000')
  await form.getByRole('button', { name: 'Zapisz nieruchomość' }).click()

  // 500 000 × 12 000 ÷ 10 000 = 600 000; wynik = 600 000 − 520 000
  const line = card.locator('[data-property="Mieszkanie testowe"]')
  await expect(card.locator('[data-kpi=nieruchomosci]')).toContainText('600 000,00 zł')
  await expect(card.locator('[data-kpi=wynik-nieruchomosci]')).toContainText('80 000,00 zł')
  await expect(line.locator('[data-how]')).toContainText('szacunek według średnich NBP')

  // najem: 3000 zł przychodu i 500 zł kosztów od 100 dni → w szczegółach pojawia się rozliczenie roku
  await line.getByRole('button', { name: 'Szczegóły i zmiany' }).click()
  const rent = line.locator('[data-events="Najem"]')
  await rent.locator('summary').click()
  await rent.getByLabel('Od dnia').fill(iso(100))
  await rent.getByLabel(/Przychód miesięczny/).fill('3000')
  await rent.getByLabel(/Koszty miesięczne/).fill('500')
  await rent.getByRole('button', { name: 'Dodaj' }).click()
  await expect(rent.locator('tbody tr')).toHaveCount(1)
  const [saved] = await read(page, 'wealth')
  expect(saved).toMatchObject({ kind: 'property', city: 'Kraków', price: 500000, costs: 20000, share: 100, rent: [{ income: 3000, costs: 500 }], rentTax: { mode: 'ryczałt' } })

  // wycena ręczna wygrywa z szacunkiem
  const manual = line.locator('[data-events="Wycena ręczna"]')
  await manual.locator('summary').click()
  await manual.getByLabel(/Wycena całej/).fill('650000')
  await manual.getByRole('button', { name: 'Dodaj' }).click()
  await expect(card.locator('[data-kpi=nieruchomosci]')).toContainText('650 000,00 zł')
  await expect(line.locator('[data-how]')).toContainText('wycena ręczna')

  // kredyt zabezpieczony na nieruchomości: 325 000 ÷ 650 000 = LTV 50%
  const loans = page.locator('#zobowiazania')
  await loans.getByRole('button', { name: '+ Dodaj zobowiązanie' }).click()
  const lf = loans.locator('[data-loan-form]')
  await lf.getByLabel('Nazwa').fill('Kredyt na mieszkanie')
  await lf.getByLabel(/Kwota kredytu/).fill('325000')
  await lf.getByLabel(/Dzień uruchomienia/).fill(iso(5))
  await lf.getByLabel('Liczba rat').fill('240')
  await lf.getByLabel(/Oprocentowanie roczne/).fill('7')
  await lf.getByLabel('Zabezpieczenie').selectOption({ label: 'Mieszkanie testowe' })
  await lf.getByRole('button', { name: 'Zapisz zobowiązanie' }).click()
  await expect(line).toContainText('LTV 50%')
  await expect(loans.locator('[data-loan="Kredyt na mieszkanie"]')).toContainText('zabezpieczenie: Mieszkanie testowe')

  // usunięcie nieruchomości zdejmuje zabezpieczenie, kredyt zostaje
  page.once('dialog', d => d.accept())
  await line.getByRole('button', { name: 'Usuń', exact: true }).click()
  await expect(card).toContainText('Brak wpisów')
  const rest = await read(page, 'wealth')
  expect(rest).toHaveLength(1)
  expect(rest[0].collateral).toBeUndefined()
})

test('bez pliku cen nieruchomość jest pokazana w cenie zakupu, z wyjaśnieniem', async ({ page }) => {
  await serve(page, null)
  await start(page, { wealth: [{ id: 'n', kind: 'property', name: 'Mieszkanie', city: 'Kraków', price: 400000, bought: iso(800), costs: 0, share: 50, valuations: [], rent: [], rentTax: { mode: 'ryczałt' } }] })
  await tab(page, /Majątek/)
  const card = page.locator('#nieruchomosci')
  await expect(card.locator('[data-no-index]')).toBeVisible()
  await expect(card.locator('[data-kpi=nieruchomosci]')).toContainText('200 000,00 zł') // udział 50%
  await expect(card.locator('[data-property="Mieszkanie"] [data-how]')).toContainText('cena zakupu')
})

test('#216: najem wpisany przed zakupem – karta ostrzega, liczy od zakupu, a starszy lokal bez najmu nie zmienia wyniku', async ({ page }) => {
  await serve(page, null)
  await page.clock.setFixedTime(new Date('2026-12-23T12:00:00+01:00'))
  const a = { id: 'a', kind: 'property', name: 'Lokal A', city: 'Kraków', price: 200000, bought: '2026-07-01', costs: 0, share: 100, valuations: [], rent: [{ from: '2025-01-01', income: 1000, costs: 0 }], rentTax: { mode: 'stawka', rate: 0 } }
  await start(page, { wealth: [a] })
  await tab(page, /Majątek/)
  const card = page.locator('#nieruchomosci'), line = card.locator('[data-property="Lokal A"]')
  await expect(line.locator('[data-date-conflict]')).toContainText('Najem jest wpisany od 01.01.2025, a zakup ma datę 01.07.2026. Najem liczę od 07.2026')
  await expect(line).toContainText('wynik: 6000,00 zł')

  // starszy lokal bez najmu nie zmienia wiersza A
  await card.getByRole('button', { name: '+ Dodaj nieruchomość' }).click()
  const f = card.locator('[data-property-form]')
  await f.getByLabel('Nazwa').fill('Lokal B')
  await f.getByLabel('Miasto').selectOption('Kraków')
  await f.getByLabel(/Cena zakupu/).fill('300000')
  await f.getByLabel(/Dzień zakupu/).fill('2025-01-01')
  await f.getByRole('button', { name: /Zapisz/ }).click()
  await expect(card.locator('[data-property="Lokal B"]')).toBeVisible()
  await expect(line).toContainText('wynik: 6000,00 zł')

  // zmiana dnia zakupu na wcześniejszy niż najem usuwa ostrzeżenie; historia najmu zostaje
  await line.getByRole('button', { name: 'Edytuj' }).click()
  await line.locator('[data-property-form]').getByLabel(/Dzień zakupu/).fill('2024-12-01')
  await line.locator('[data-property-form]').getByRole('button', { name: /Zapisz/ }).click()
  await expect(line.locator('[data-date-conflict]')).toHaveCount(0)
  await expect(line).toContainText('wynik: 24 000,00 zł')
  expect((await read(page, 'wealth')).find((w: any) => w.id === 'a')!.rent).toHaveLength(1)
})

test('własne mieszkanie: bez pól i wyników najmu; starszy wpis bez przeznaczenia działa jak dotąd', async ({ page }) => {
  const bought = iso(500)
  await serve(page, index(quarterOf(bought)))
  await start(page)
  await tab(page, /Majątek/)
  const card = page.locator('#nieruchomosci')
  await card.getByRole('button', { name: '+ Dodaj nieruchomość' }).click()
  const form = card.locator('[data-property-form]')
  await form.getByLabel('Przeznaczenie').selectOption('home')
  await expect(form.getByLabel('Podatek od najmu')).toHaveCount(0)
  await form.getByLabel('Nazwa').fill('Dom testowy')
  await form.getByLabel('Miasto').selectOption('Kraków')
  await form.getByLabel(/Cena zakupu/).fill('500000')
  await form.getByLabel('Dzień zakupu').fill(bought)
  await form.getByRole('button', { name: 'Zapisz nieruchomość' }).click()
  const row = card.locator('[data-property="Dom testowy"]')
  await expect(row).toContainText('mieszkam')
  await expect(row).toContainText('zmiana wartości ponad koszt')
  await row.getByRole('button', { name: 'Szczegóły i zmiany' }).click()
  await expect(row.locator('[data-events="Najem"]')).toHaveCount(0)
  await expect(row.locator('[data-property-details]')).not.toContainText('najem')
  await expect(card.locator('[data-kpi="najem"]')).toHaveCount(0)
  await page.reload()
  const [saved] = await read(page, 'wealth')
  expect(saved.home).toBe(true)
  // starszy wpis (bez pola) i przełączenie na wynajem
  await tab(page, /Majątek/)
  await card.locator('[data-property="Dom testowy"]').getByRole('button', { name: 'Edytuj' }).click()
  await card.locator('[data-property-form]').getByLabel('Przeznaczenie').selectOption('rent')
  await card.getByRole('button', { name: 'Zapisz zmiany' }).click()
  await expect(card.locator('[data-property="Dom testowy"]')).not.toContainText('mieszkam')
})
