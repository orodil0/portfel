/** 14: kafelek podatku, „Optymalizuj” i symulacja sprzedaży pokazują tę samą obniżkę; kafelek ma stały zakres. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx, open } from './helpers'

const Y = new Date().getFullYear()
const Z = acc(1, 'Zwykły'), IKE = acc(2, 'Moje IKE', { wrapper: 'IKE' })
const data = () => ({
  accounts: [Z, IKE],
  tx: [
    { id: 1, ...tx(Z.key, `${Y}-01-02`, 'DEPOSIT', { amount: 3000 }) },
    { id: 2, ...tx(Z.key, `${Y}-01-03`, 'BUY', { symbol: 'ZYSK', quantity: 1, price: 1000 }) },
    { id: 3, ...tx(Z.key, `${Y}-01-04`, 'SELL', { symbol: 'ZYSK', quantity: 1, price: 5189 }) },
    { id: 4, ...tx(Z.key, `${Y}-01-05`, 'BUY', { symbol: 'STRATA', quantity: 1, price: 1000 }) },
    { id: 5, ...tx(Z.key, `${Y}-01-05`, 'BUY', { symbol: 'BEZCENY', quantity: 1, price: 100 }) },
    { id: 6, ...tx(IKE.key, `${Y}-01-02`, 'DEPOSIT', { amount: 1000 }) },
  ],
  prices: [{ symbol: 'STRATA', price: 501.2, currency: 'PLN', asOf: `${Y}-01-06T16:00:00.000Z`, source: 'ręcznie' }],
})

test('14: dochód 4189 zł i strata do realizacji 498,80 zł – kafelek, „Optymalizuj” i symulacja pokazują 95,00 zł (nie 94,77 zł)', async ({ page }) => {
  await start(page, data())
  const tile = page.locator('[data-tax-tile]')
  await expect(tile).toContainText(`Podatek ${Y} · rachunki zwykłe`)
  await expect(tile.locator('b')).toHaveText('796,00 zł')
  await expect(tile.locator('[data-tax-save]')).toHaveText('możesz obniżyć o 95,00 zł')
  await tab(page, /Optymalizuj/)
  await expect(page.locator('[data-harvest] b')).toHaveText('95,00 zł')
  await expect(page.locator('[data-harvest]')).toContainText('796,00 zł → 701,00 zł')
  await expect(page.locator('[data-harvest-unpriced]')).toContainText('1 pozycja bez ceny')
  const d = new Date().toISOString().slice(5, 10)
  await expect(page.locator('[data-year-end]')).toHaveCount(d > '12-15' ? 1 : 0)
  // symulacja sprzedaży jedynej pozycji ze stratą: trzy liczby, po − przed = zmiana
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  await sim.getByLabel('Pozycja').selectOption({ label: await sim.locator('option', { hasText: 'STRATA' }).innerText() })
  await expect(sim.locator('[data-sim-before] b')).toHaveText('796,00 zł')
  await expect(sim.locator('[data-sim-after] b')).toHaveText('701,00 zł')
  await expect(sim.locator('[data-sim-delta] b')).toHaveText('−95,00 zł')
  // po przeładowaniu kafelek pokazuje to samo
  await page.reload()
  await tab(page, /Pulpit/)
  await expect(page.locator('[data-tax-save]')).toHaveText('możesz obniżyć o 95,00 zł')
})

test('14: widok samego IKE – kafelek podatku pokazuje zakres zamiast kwoty', async ({ page }) => {
  await start(page, data())
  await page.getByRole('combobox').first().selectOption({ label: 'Moje IKE (IKE)' })
  const tile = page.locator('[data-tax-tile]')
  await expect(tile.locator('[data-tax-scope]')).toHaveText('PIT-38 dotyczy rachunków zwykłych – w tym widoku ich nie ma')
  await expect(tile).not.toContainText('796')
  await expect(tile).not.toContainText('możesz obniżyć')
  // widok rachunku zwykłego: kwota i dopisek o zakresie
  await page.getByRole('combobox').first().selectOption({ label: 'Zwykły' })
  await expect(tile.locator('b')).toHaveText('796,00 zł')
  await expect(tile).toContainText('wszystkie rachunki zwykłe, nie tylko ten widok')
})

test('symulator: wybrana pozycja znika z listy po zmianie rodzaju rachunku w drugiej karcie – zostaje pierwsza dostępna ze swoją ilością i ceną', async ({ page, context }) => {
  const day = '2026-01-10'
  await start(page, {
    accounts: [acc(1, 'Pierwszy'), acc(2, 'Drugi')],
    tx: [tx('Test|1', day, 'BUY', { symbol: 'AAA', quantity: 3, price: 100 }), tx('Test|2', day, 'BUY', { symbol: 'BBB', quantity: 7, price: 200 })],
    prices: [{ symbol: 'AAA', price: 110, currency: 'PLN', asOf: day, source: 'ręcznie' }, { symbol: 'BBB', price: 220, currency: 'PLN', asOf: day, source: 'ręcznie' }],
  })
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  const pick = sim.getByLabel('Pozycja')
  // wybieramy drugą pozycję z listy (mniejszą)
  await expect(pick.locator('option').nth(1)).toContainText('AAA')
  await pick.selectOption({ label: await pick.locator('option').nth(1).innerText() })
  await expect(sim.getByLabel('Ilość')).toHaveValue('3')

  const other = await context.newPage()
  await open(other)
  await tab(other, /Więcej/)
  await other.getByLabel('Rodzaj rachunku Pierwszy').selectOption('IKE')

  await expect(pick.locator('option')).toHaveCount(1)
  await expect(pick.locator('option:checked')).toContainText('BBB')
  await expect(sim.getByLabel('Ilość')).toHaveValue('7')
  await expect(sim.getByLabel(/^Cena/)).toHaveValue('220')
  await expect(sim.locator('[data-sim-none]')).toHaveCount(0)
})
