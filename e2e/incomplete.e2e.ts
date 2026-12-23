/**
 * #160 i #161 w przeglądarce: niepełne dane nie wyglądają jak pełne.
 * #160 – sprzedaż bez zakupu w historii: Portfel i Podatek pokazują walor, brakującą ilość i sposób uzupełnienia, a wynik, stopa i podatek są oznaczone.
 * #161 – pozycja bez ceny: stopka „Razem” zachowuje znany koszt, udziały odnoszą się do części wycenionej, brak ceny nie jest „różnicą kursową”.
 * Sprawdzane są zapisane dane i ekran po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, seed, read, importFiles, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Test 1', { manual: false }), B = acc(2, 'Test 2', { manual: false })
const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const reopen = async (page: Page, name: RegExp) => { await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, name) }

test('#160: sprzedaż bez zakupu – Portfel i Podatek oznaczają niepełne kwoty i pokazują, czego brakuje; uzupełnienie zakupu 2 × 100 daje koszt 200 i wynik 100 bez ostrzeżenia', async ({ page }) => {
  await start(page, { accounts: [A], tx: [{ id: 1, ...tx(A.key, '2026-03-01', 'DEPOSIT', { amount: 1000 }) }] })
  await importFiles(page, [{ name: 'sprzedaz.csv', text: H + '2026-03-03;Test;1;SELL;ABC;2;150;PLN;0;\n' }])
  await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
  expect((await read(page, 'tx')).filter(t => t.type === 'SELL').map(t => [t.account, t.symbol, t.quantity, t.price])).toEqual([[A.key, 'ABC', 2, 150]])

  // Portfel po przeładowaniu: gotówka 1300, ale wynik i stopa nie są pokazywane jako pełne
  await reopen(page, /Analizy/)
  const result = page.locator('#wynik')
  await expect(result.locator('[data-uncosted-kpi]')).toContainText('—')
  await expect(result.locator('[data-uncosted-kpi]')).toContainText('sprzedaż bez zakupu: 1')
  await expect(result.locator('.kpi', { hasText: 'Stopa roczna' })).toContainText('—')
  const warn = result.locator('#sprzedaz-bez-zakupu')
  await expect(warn).toContainText('Sprzedaż bez zakupu w historii: 1.')
  await expect(warn.locator('[data-uncosted="ABC"]')).toContainText('2 szt.')
  await expect(warn.locator('[data-uncosted="ABC"]')).toContainText('300,00 zł')
  await expect(warn).toContainText('Jak uzupełnić')
  await expect(warn).toContainText('zakup z ceną 0')
  await expect(result).toContainText('niepełny – sprzedaż bez znanego kosztu')

  // Podatek 2026 po przeładowaniu: przychód znany, koszt, dochód i podatek oznaczone, podział na brokerów i eksport też
  await reopen(page, /Podatek/)
  const kpis = page.locator('.kpis').first()
  await expect(kpis.locator('.kpi', { hasText: 'Przychód' })).toContainText('300,00 zł')
  await expect(kpis.locator('.kpi', { hasText: 'Koszty' })).toContainText('0,00 zł + ?')
  await expect(kpis.locator('.kpi', { hasText: 'Dochód' })).toContainText('≤ 300,00 zł')
  await expect(kpis.locator('.kpi', { hasText: 'Podatek' })).toContainText('≤ 57,00 zł')
  await expect(page.locator('#sprzedaz-bez-zakupu')).toContainText('dochód jest zawyżony najwyżej o 300,00 zł')
  await expect(page.locator('#sprzedaz-bez-zakupu [data-uncosted="ABC"]')).toContainText('2 szt.')
  await expect(page.locator('.card', { hasText: 'Wg brokera' })).toContainText('niepełne: sprzedaż bez znanego kosztu (1)')
  await expect(page.locator('.card', { hasText: 'Wynik wg instrumentu' })).toContainText('koszt części sztuk nieznany')
  await expect(page.locator('[data-loss-note]')).toBeVisible()
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Pobierz zestawienie CSV' }).click()])
  const csv = await (await import('node:fs/promises')).readFile(await dl.path(), 'utf8')
  expect(csv).toContain('sztuk_bez_zakupu')
  expect(csv).toMatch(/ABC;2;300,00;;;2;"?koszt nieznany: brak zakupu 2 szt\. w historii/)

  // uzupełnienie wcześniejszego zakupu 2 × 100 zł
  await seed(page, { tx: [{ id: 50, ...tx(A.key, '2026-03-02', 'BUY', { symbol: 'ABC', quantity: 2, price: 100, source: 'manual' }) }] })
  await tab(page, /Podatek/)
  await expect(page.locator('#sprzedaz-bez-zakupu')).toHaveCount(0)
  await expect(page.locator('.kpis').first().locator('.kpi', { hasText: 'Koszty' })).toHaveText(/Koszty\s*200,00 zł$/)
  await expect(page.locator('.kpis').first().locator('.kpi', { hasText: 'Dochód' })).toHaveText(/Dochód\s*100,00 zł$/)
  await expect(page.locator('.kpis').first().locator('.kpi', { hasText: 'Podatek' })).toHaveText(/Podatek\s*19,00 zł$/)
  await tab(page, /Analizy/)
  await expect(page.locator('#wynik #sprzedaz-bez-zakupu')).toHaveCount(0)
  await expect(page.locator('#wynik .kpi.hl')).toContainText('100,00 zł')
})

test('#160: jawny koszt zero (zakup z ceną 0) nie jest brakiem zakupu; brak części partii pokazuje brakującą 1 szt.', async ({ page }) => {
  await start(page, { accounts: [A, B], tx: [
    { id: 1, ...tx(A.key, '2026-03-01', 'DEPOSIT', { amount: 1000 }) }, { id: 2, ...tx(A.key, '2026-03-02', 'BUY', { symbol: 'ABC', quantity: 2, price: 0 }) }, { id: 3, ...tx(A.key, '2026-03-03', 'SELL', { symbol: 'ABC', quantity: 2, price: 150 }) },
    { id: 4, ...tx(B.key, '2026-03-01', 'DEPOSIT', { amount: 1000 }) }, { id: 5, ...tx(B.key, '2026-03-02', 'BUY', { symbol: 'XYZ', quantity: 1, price: 100 }) }, { id: 6, ...tx(B.key, '2026-03-03', 'SELL', { symbol: 'XYZ', quantity: 2, price: 150 }) }] })
  await reopen(page, /Podatek/)
  const warn = page.locator('#sprzedaz-bez-zakupu')
  await expect(warn).toContainText('Sprzedaż bez zakupu w historii: 1.')
  await expect(warn.locator('[data-uncosted="XYZ"]')).toContainText('1 szt.')
  await expect(warn.locator('[data-uncosted="XYZ"]')).toContainText('150,00 zł')
  await expect(warn.locator('[data-uncosted="ABC"]')).toHaveCount(0)
  // filtr rachunku w Portfelu: rachunek z udokumentowanym kosztem zero ma pełny wynik, drugi – nie
  await tab(page, /Analizy/)
  const pick = page.getByRole('combobox').first()
  await pick.selectOption({ label: 'Test 1' })
  await expect(page.locator('#wynik #sprzedaz-bez-zakupu')).toHaveCount(0)
  await expect(page.locator('#wynik .kpi.hl')).toContainText('300,00 zł')
  await pick.selectOption({ label: 'Test 2' })
  await expect(page.locator('#wynik [data-uncosted-kpi]')).toContainText('sprzedaż bez zakupu: 1')
})

test('#161: pozycja bez ceny – stopka „Razem” ma koszt 200 zł, udziały odnoszą się do części wycenionej, brak ceny nie trafia do „Różnic kursowych i innych”; po uzupełnieniu ceny udziały 80% i 20%, wynik 0', async ({ page }) => {
  await start(page, { accounts: [A], tx: [{ id: 1, ...tx(A.key, '2026-03-01', 'DEPOSIT', { amount: 1000 }) }, { id: 2, ...tx(A.key, '2026-03-02', 'BUY', { symbol: 'ABC', quantity: 1, price: 200 }) }] })
  await reopen(page, /Pozycje/)
  const foot = page.locator('#pozycje-razem')
  await expect(foot.locator('[data-col="koszt"]')).toHaveText('200,00 zł')
  await expect(foot.locator('[data-col="wartosc"]')).toContainText('800,00 zł')
  await expect(foot.locator('[data-col="wartosc"]')).toContainText('część wyceniona')
  await expect(foot.locator('[data-col="udzial"]')).toHaveText('100% części wycenionej')
  await expect(foot.locator('[data-col="zysk"]')).toHaveText('—')
  await expect(page.locator('[data-unpriced-note]')).toContainText('udziały odnoszą się tylko do wycenionej części portfela')
  // „Skąd ten wynik”: znane przepływy widoczne, koszt pozycji bez ceny osobno, nie jako strata ani różnica kursowa
  await tab(page, /Analizy/)
  await page.locator('#wynik details summary', { hasText: 'Skąd ten wynik' }).click()
  await expect(page.locator('#rozbicie-kapital')).toContainText('1000,00 zł')
  await expect(page.locator('#rozbicie-wynik')).not.toContainText('200,00')
  await expect(page.locator('#rozbicie-wynik')).not.toContainText('Różnice kursowe')
  await expect(page.locator('#rozbicie-wynik')).not.toContainText('Zaokrąglenia')
  await expect(page.locator('#rozbicie-bez-ceny')).toContainText('koszt zakupu 200,00 zł, wartość — (nieznana)')
  // uzupełnienie ceny 200 zł: wariant kontrolny
  await seed(page, { prices: [{ symbol: 'ABC', price: 200, currency: 'PLN', asOf: '2026-12-20', source: 'ręcznie' }] })
  await tab(page, /Pozycje/)
  await expect(foot.locator('[data-col="koszt"]')).toHaveText('200,00 zł')
  await expect(foot.locator('[data-col="udzial"]')).toHaveText('100%')
  await expect(page.locator('tr', { hasText: 'ABC' }).locator('[data-col="udzial"]')).toHaveText('20,0%')
  await expect(page.locator('#wolne-srodki [data-col="udzial"]')).toHaveText('80,0%')
  await expect(foot.locator('[data-col="zysk"]')).toHaveText('0,00 zł')
  await expect(page.locator('[data-unpriced-note]')).toHaveCount(0)
  await tab(page, /Analizy/)
  await expect(page.locator('#wynik')).toBeVisible()
  await expect(page.locator('#rozbicie-bez-ceny')).toHaveCount(0)
})

test('#161: wiele pozycji i zmiana filtra – koszt pozycji bez ceny zostaje w sumie, zysk tylko z pozycji z ceną; rachunek bez braków nie ma oznaczeń', async ({ page }) => {
  await start(page, { accounts: [A, B], prices: [{ symbol: 'XYZ', price: 150, currency: 'PLN', asOf: '2026-12-20', source: 'ręcznie' }], tx: [
    { id: 1, ...tx(A.key, '2026-03-01', 'DEPOSIT', { amount: 1000 }) }, { id: 2, ...tx(A.key, '2026-03-02', 'BUY', { symbol: 'ABC', quantity: 1, price: 200 }) },
    { id: 3, ...tx(B.key, '2026-03-01', 'DEPOSIT', { amount: 500 }) }, { id: 4, ...tx(B.key, '2026-03-02', 'BUY', { symbol: 'XYZ', quantity: 1, price: 100 }) }] })
  await reopen(page, /Pozycje/)
  const foot = page.locator('#pozycje-razem')
  await expect(foot.locator('[data-col="koszt"]')).toHaveText('300,00 zł')
  await expect(foot.locator('[data-col="zysk"]')).toContainText('50,00 zł')
  await expect(foot.locator('[data-col="zysk"]')).toContainText('bez 1 poz.')
  await expect(foot.locator('[data-col="zysk-pc"]')).toContainText('50')
  await expect(foot.locator('[data-col="udzial"]')).toHaveText('100% części wycenionej')
  const pick = page.getByRole('combobox').first()
  await pick.selectOption({ label: 'Test 2' })
  await expect(foot.locator('[data-col="koszt"]')).toHaveText('100,00 zł')
  await expect(foot.locator('[data-col="udzial"]')).toHaveText('100%')
  await expect(page.locator('[data-unpriced-note]')).toHaveCount(0)
  await pick.selectOption({ label: 'Test 1' })
  await expect(foot.locator('[data-col="koszt"]')).toHaveText('200,00 zł')
  await expect(page.locator('[data-unpriced-note]')).toBeVisible()
})
