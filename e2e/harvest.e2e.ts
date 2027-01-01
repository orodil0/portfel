/** 14: kafelek podatku, „Optymalizuj” i symulacja sprzedaży pokazują tę samą obniżkę; kafelek ma stały zakres. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx, open, NOW } from './helpers'

const Y = new Date(NOW).getFullYear()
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
  // stały dzień w środku roku: w ostatnich dniach grudnia sprzedaż rozlicza się już w następnym roku i oszczędność wynosi 0 zł (test niżej)
  await page.clock.setFixedTime(new Date(`${Y}-06-15T12:00:00+02:00`))
  await start(page, data())
  const tile = page.locator('[data-tax-tile]')
  await expect(tile).toContainText(`Podatek ${Y} · rachunki zwykłe`)
  await expect(tile.locator('b')).toHaveText('796,00 zł')
  await expect(tile.locator('[data-tax-save]')).toHaveText('możesz obniżyć o 95,00 zł')
  await tab(page, /Optymalizuj/)
  await expect(page.locator('[data-harvest] b')).toHaveText('95,00 zł')
  await expect(page.locator('[data-harvest]')).toContainText('796,00 zł → 701,00 zł')
  await expect(page.locator('[data-harvest-unpriced]')).toContainText('1 pozycja bez ceny')
  await expect(page.locator('[data-year-end]')).toHaveCount(0)
  await expect(page.locator('[data-harvest-later]')).toHaveCount(0)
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

test('koniec roku: 28.12 strata obniża podatek roku, 30.12 już nie – kafelek, „Optymalizuj” i symulator mówią to samo; portfel mieszany liczy tylko rynek rozliczany w roku', async ({ page }) => {
  const d = () => ({
    accounts: [Z],
    tx: [
      { id: 1, ...tx(Z.key, '2026-01-03', 'BUY', { symbol: 'A.PL', quantity: 1, price: 100 }) },
      { id: 2, ...tx(Z.key, '2026-01-04', 'SELL', { symbol: 'A.PL', quantity: 1, price: 200 }) },
      { id: 3, ...tx(Z.key, '2026-01-05', 'BUY', { symbol: 'B.PL', quantity: 1, price: 200 }) }],
    prices: [{ symbol: 'B.PL', price: 100, currency: 'PLN', asOf: '2026-12-23T16:00:00.000Z', source: 'ręcznie' }],
  })
  const harvest = page.locator('[data-harvest]'), sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  // 28.12.2026: ostatnia sesja GPW rozliczana w roku
  await page.clock.setFixedTime(new Date('2026-12-28T12:00:00+01:00'))
  await start(page, d())
  await expect(page.locator('[data-tax-save]')).toHaveText('możesz obniżyć o 19,00 zł')
  await tab(page, /Optymalizuj/)
  await expect(harvest.locator('b')).toHaveText('19,00 zł')
  await expect(harvest).toContainText('19,00 zł → 0,00 zł')
  await expect(page.locator('[data-harvest-later]')).toHaveCount(0)
  await expect(sim.locator('[data-sim-before]')).toContainText('Podatek 2026 przed')
  await expect(sim.locator('[data-sim-delta] b')).toHaveText('−19,00 zł')

  // 30.12.2026: sprzedaż rozliczy się 5.01.2027
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00+01:00'))
  await page.reload()
  await tab(page, /Pulpit/)
  await expect(page.locator('[data-tax-tile] b')).toHaveText('19,00 zł')
  await expect(page.locator('[data-tax-save]')).toHaveCount(0)
  await tab(page, /Optymalizuj/)
  await expect(harvest.locator('b')).toHaveText('0,00 zł')
  await expect(harvest).toContainText('19,00 zł → 19,00 zł')
  await expect(page.locator('[data-harvest-later]')).toContainText(/Strata jednej pozycji \(.?100,00 zł\) nie obniży już podatku za 2026 r\..*wynosi więc 0 zł/)
  await expect(sim.locator('[data-sim-before]')).toContainText('Podatek 2027 przed')
  await expect(sim.locator('[data-sim-settles]')).toContainText(/0?5\.01\.2027/)
  await expect(sim.locator('[data-sim-delta] b')).toHaveText('0,00 zł')
})

test('koniec roku, portfel mieszany 30.12: strata z GPW przechodzi na 2027, strata z USA (rozrachunek następnego dnia) jeszcze obniża podatek 2026', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00+01:00'))
  await start(page, {
    accounts: [Z],
    tx: [
      { id: 1, ...tx(Z.key, '2026-01-03', 'BUY', { symbol: 'A.PL', quantity: 1, price: 100 }) },
      { id: 2, ...tx(Z.key, '2026-01-04', 'SELL', { symbol: 'A.PL', quantity: 1, price: 300 }) },
      { id: 3, ...tx(Z.key, '2026-01-05', 'BUY', { symbol: 'B.PL', quantity: 1, price: 200 }) },
      { id: 4, ...tx(Z.key, '2026-01-05', 'BUY', { symbol: 'C.US', quantity: 1, price: 150 }) }],
    prices: [{ symbol: 'B.PL', price: 100, currency: 'PLN', asOf: '2026-12-23T16:00:00.000Z', source: 'ręcznie' }, { symbol: 'C.US', price: 100, currency: 'PLN', asOf: '2026-12-23T16:00:00.000Z', source: 'ręcznie' }],
  })
  // podatek 38 zł od dochodu 200 zł; liczy się tylko strata 50 zł z USA: 19% × 150 = 28,50 → 29 zł (zaokrąglenie zeznania)
  await expect(page.locator('[data-tax-tile] b')).toHaveText('38,00 zł')
  await tab(page, /Optymalizuj/)
  await expect(page.locator('[data-harvest]')).toContainText('38,00 zł → 29,00 zł')
  await expect(page.locator('[data-harvest] b')).toHaveText('9,00 zł')
  await expect(page.locator('[data-harvest-later]')).toContainText(/Strata jednej pozycji \(.?100,00 zł\).*obejmuje tylko pozostałe pozycje/)
})

for (const [when, year] of [['2026-12-28T23:59:00+01:00', 2026], ['2026-12-29T00:30:00+01:00', 2027], ['2026-12-29T01:01:00+01:00', 2027]] as const) {
  test(`po północy jeden dzień dla całego ekranu: ${when.slice(0, 16)} w Warszawie – oszczędność, wskazówka i symulator wskazują rok ${year}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(when))
    await start(page, {
      accounts: [Z],
      tx: [
        { id: 1, ...tx(Z.key, '2026-01-03', 'BUY', { symbol: 'A.PL', quantity: 1, price: 100 }) },
        { id: 2, ...tx(Z.key, '2026-01-04', 'SELL', { symbol: 'A.PL', quantity: 1, price: 200 }) },
        { id: 3, ...tx(Z.key, '2026-01-05', 'BUY', { symbol: 'B.PL', quantity: 1, price: 200 }) }],
      prices: [{ symbol: 'B.PL', price: 100, currency: 'PLN', asOf: '2026-12-23T16:00:00.000Z', source: 'ręcznie' }],
    })
    await tab(page, /Optymalizuj/)
    const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
    await expect(page.locator('[data-harvest] b')).toHaveText(year === 2026 ? '19,00 zł' : '0,00 zł')
    await expect(page.locator('[data-harvest-later]')).toHaveCount(year === 2026 ? 0 : 1)
    await expect(sim.locator('[data-sim-before]')).toContainText(`Podatek ${year} przed`)
    await expect(sim.locator('[data-sim-delta] b')).toHaveText(year === 2026 ? '−19,00 zł' : '0,00 zł')
    await expect(sim.locator('[data-sim-settles]')).toHaveCount(year === 2026 ? 0 : 1)
  })
}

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
