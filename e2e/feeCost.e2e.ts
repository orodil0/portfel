/**
 * A13 w przeglądarce: opłata nieznanego rodzaju nie wchodzi do kosztów PIT-38 bez decyzji, a opłata za prowadzenie rachunku wchodzi.
 * Decyzja „koszt podatkowy” jest zapisana poza wpisem; sprawdzane są zapisane dane i ekran po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, meta, read, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })

test('A13: nieznany typ XTB −5 zł poza kosztami i „do sprawdzenia”; po zaznaczeniu „koszt podatkowy” koszty rosną o 5 zł; opłata za prowadzenie rachunku 10 zł w wierszu „poza transakcjami”', async ({ page }) => {
  await start(page, { accounts: [A], tx: [
    { id: 1, ...tx(A.key, '2026-01-10', 'BUY', { symbol: 'AAA.PL', quantity: 1, price: 100 }) },
    { id: 2, ...tx(A.key, '2026-02-10', 'SELL', { symbol: 'AAA.PL', quantity: 1, price: 300 }) },
    { id: 3, ...tx(A.key, '2026-03-01', 'FEE', { amount: -5, source: 'xtb', extId: 'xtb:1:78', note: 'nieznany typ XTB: Mystery charge' }) },
    { id: 4, ...tx(A.key, '2026-04-01', 'FEE', { amount: -10, note: 'prowadzenie rachunku' }) }] })
  await tab(page, /Podatek/)
  const kpis = page.locator('.kpis').first(), card = page.locator('#oplaty')
  await expect(kpis.locator('.kpi', { hasText: 'Koszty' })).toContainText('110,00 zł')
  await expect(page.locator('[data-fees-row]')).toContainText('10,00 zł')
  await expect(page.locator('[data-fees-row]')).toContainText('niepełne: 1 do sprawdzenia, 5,00 zł poza kosztami')
  await expect(page.locator('[data-fees-other]')).toContainText('10,00 zł')
  await expect(card.locator('[data-fees-verify]')).toContainText('1 opłata nieznanego rodzaju (5,00 zł) – do sprawdzenia')
  const unknown = card.locator('[data-fee="xtb:1:78"]'), manual = card.locator('[data-fee="id:4"]')
  await expect(unknown).toContainText('nieznana · do sprawdzenia')
  await expect(unknown.getByRole('checkbox')).not.toBeChecked()
  await expect(manual).toContainText('rachunkowa')
  await expect(manual.getByRole('checkbox')).toBeChecked()
  expect(await meta(page, 'feeCost')).toBeUndefined()

  await unknown.getByRole('checkbox').click() // pole odzwierciedla zapisany stan – zmienia się po zapisie decyzji
  await expect(unknown.getByRole('checkbox')).toBeChecked()
  await expect(kpis.locator('.kpi', { hasText: 'Koszty' })).toContainText('115,00 zł')
  expect(await meta(page, 'feeCost')).toEqual({ 'xtb:1:78': true })
  expect((await read(page, 'tx')).find(t => t.id === 3)).toMatchObject({ type: 'FEE', amount: -5, note: 'nieznany typ XTB: Mystery charge' }) // wpis bez zmian

  await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /Podatek/)
  await expect(kpis.locator('.kpi', { hasText: 'Koszty' })).toContainText('115,00 zł')
  await expect(kpis.locator('.kpi', { hasText: 'Dochód' })).toContainText('185,00 zł')
  await expect(page.locator('[data-fees-row]')).toContainText('15,00 zł')
  await expect(page.locator('[data-fees-row]')).not.toContainText('do sprawdzenia')
  await expect(page.locator('[data-fees-other]')).toContainText('15,00 zł')
  await expect(card.locator('[data-fees-verify]')).toHaveCount(0)
  await expect(unknown.getByRole('checkbox')).toBeChecked()
  await expect(unknown).toContainText('Twój wybór')

  // zestawienie CSV ma te same kwoty opłat co karta PIT-38
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Pobierz zestawienie CSV' }).click()])
  const stream = await file.createReadStream(), chunks: Buffer[] = []
  for await (const c of stream) chunks.push(c as Buffer)
  const csv = Buffer.concat(chunks).toString('utf8')
  expect(csv).toContain(';;opłaty w kosztach;;;15,00;;;')
  expect(csv).toContain(';;w tym opłaty poza transakcjami;;;15,00;;;')
  expect(csv).not.toContain('opłaty do sprawdzenia')
})
