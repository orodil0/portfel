/**
 * #202: po północy czasu polskiego formularze podpowiadają i przyjmują bieżący dzień lokalny (nie dzień UTC).
 * Zegar ustawiony na stałe, strefa Europe/Warsaw (playwright.config.ts); oczekiwane daty wpisane w teście.
 */
import { test, expect, start, read, tab, acc } from './helpers'

const saving = (date: string) => ({ id: 'a', kind: 'saving', type: 'konto oszczędnościowe', name: 'Konto', currency: 'PLN', balances: [{ date, amount: 100 }] })
const CASES = [
  { name: 'zimą, 24.12.2026 godz. 00:30', utc: '2026-12-23T23:30:00Z', yesterday: '2026-12-23', today: '2026-12-24', tomorrow: '2026-12-25' },
  { name: 'latem, 14.07.2026 godz. 01:30', utc: '2026-07-13T23:30:00Z', yesterday: '2026-07-13', today: '2026-07-14', tomorrow: '2026-07-15' },
]

for (const c of CASES) {
  test(`oszczędności ${c.name}: nowe saldo z datą domyślną nie zastępuje wczorajszego`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(c.utc))
    await start(page, { wealth: [saving(c.yesterday)] })
    await tab(page, /Majątek/)
    const line = page.locator('#oszczednosci [data-saving="Konto"]')
    await line.getByRole('button', { name: 'Aktualizuj saldo' }).click()
    const day = line.getByLabel('Stan na dzień')
    await expect(day).toHaveValue(c.today)
    await expect(day).toHaveAttribute('max', c.today)
    // jutro pozostaje zablokowane
    await day.fill(c.tomorrow)
    await line.getByLabel(/Nowe saldo/).fill('150')
    await line.getByRole('button', { name: 'Zapisz saldo' }).click()
    await expect(line.getByRole('alert')).toContainText('nie późniejszy niż dzisiaj')
    await day.fill(c.today)
    await line.getByRole('button', { name: 'Zapisz saldo' }).click()
    await expect(page.locator('#oszczednosci [data-kpi=dostepne]')).toContainText('150,00 zł')
    const want = [{ date: c.yesterday, amount: 100 }, { date: c.today, amount: 150 }]
    expect((await read(page, 'wealth'))[0].balances).toEqual(want)
    // po ponownym otwarciu oba dni zostają; celowa korekta tego samego dnia nadal zastępuje wpis
    await page.reload()
    await tab(page, /Majątek/)
    await line.getByRole('button', { name: 'Aktualizuj saldo' }).click()
    await line.getByLabel(/Nowe saldo/).fill('160')
    page.once('dialog', d => void d.accept()) // #202: zastąpienie salda z tego samego dnia wymaga potwierdzenia
    await line.getByRole('button', { name: 'Zapisz saldo' }).click()
    await expect(page.locator('#oszczednosci [data-kpi=dostepne]')).toContainText('160,00 zł')
    expect((await read(page, 'wealth'))[0].balances).toEqual([want[0], { date: c.today, amount: 160 }])
  })
}

test('nowa oszczędność, zobowiązanie i ręczny stan rachunku po północy: bieżący dzień lokalny jest domyślny i dozwolony', async ({ page }) => {
  const c = CASES[0]
  await page.clock.setFixedTime(new Date(c.utc))
  await start(page, { accounts: [acc(1, 'Rachunek testowy')] })
  await tab(page, /Majątek/)
  // oszczędności: nowy wpis
  const sav = page.locator('#oszczednosci')
  await sav.getByRole('button', { name: '+ Dodaj oszczędności' }).click()
  await expect(sav.getByLabel('Stan na dzień')).toHaveValue(c.today)
  await sav.getByLabel('Nazwa').fill('Nowe konto')
  await sav.getByLabel('Saldo').fill('500')
  await sav.getByRole('button', { name: 'Zapisz wpis' }).click()
  await expect(sav.locator('[data-saving="Nowe konto"]')).toContainText('stan na 24.12.2026')
  // zobowiązania: dzisiejszy dzień lokalny przechodzi walidację
  const loans = page.locator('#zobowiazania')
  await loans.getByRole('button', { name: '+ Dodaj zobowiązanie' }).click()
  await expect(loans.getByLabel(/Dzień uruchomienia/)).toHaveAttribute('max', c.today)
  await loans.getByLabel('Nazwa').fill('Pożyczka')
  await loans.getByLabel(/Kwota kredytu/).fill('1200')
  await loans.getByLabel(/Dzień uruchomienia/).fill(c.today)
  await loans.getByLabel('Liczba rat').fill('12')
  await loans.getByLabel(/Oprocentowanie roczne/).fill('0')
  await loans.getByRole('button', { name: 'Zapisz zobowiązanie' }).click()
  await expect(loans.locator('[data-kpi=dlug]')).toContainText('1200,00 zł')
  expect((await read(page, 'wealth')).find(w => w.kind === 'loan')!.start).toBe(c.today)
  // ręczny stan rachunku: data domyślna
  await tab(page, /Dane i ustawienia/)
  await page.locator('#rachunki').getByRole('button', { name: 'Stan na dzień' }).click()
  await expect(page.locator('#rachunki input[type=date]').first()).toHaveValue(c.today)
})

test('noc sylwestrowa, 01.01.2027 godz. 00:30: nowy rok w podatku na pulpicie, w filtrach transakcji i przy archiwizacji', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-31T23:30:00Z'))
  await start(page, { accounts: [acc(1, 'Rachunek testowy')], tx: [{ id: 1, account: 'Test|1', date: '2026-03-02T12:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 100, source: 'xtb', extId: 'x1' }] })
  await expect(page.locator('[data-tax-tile]')).toContainText('Podatek 2027')
  await tab(page, /Transakcje/)
  await page.locator('#tx-filtry summary').click()
  const filters = page.locator('#tx-filtry')
  await filters.getByRole('button', { name: 'ten rok' }).click()
  await expect(filters.getByLabel('Data od')).toHaveValue('2027-01-01')
  await filters.getByRole('button', { name: 'poprzedni rok' }).click()
  await expect(filters.getByLabel('Data od')).toHaveValue('2026-01-01')
  await filters.getByRole('button', { name: '12 mies.' }).click()
  await expect(filters.getByLabel('Data od')).toHaveValue('2026-01-01')
  await tab(page, /Więcej/)
  await page.locator('#rachunki').getByRole('button', { name: 'Archiwizuj' }).first().click()
  const anyway = page.getByRole('button', { name: 'Archiwizuj mimo to' })
  if (await anyway.count()) await anyway.click()
  await expect.poll(async () => (await read(page, 'accounts'))[0].archived).toBe('2027-01-01')
})
