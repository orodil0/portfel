/**
 * A14 i A06 w przeglądarce: przelew przychodzący na IKE wymaga klasyfikacji, rok bez limitu nie daje zwrotu z IKZE,
 * a kolejność IKE i IKZE zależy od stawki podatku. Zapisane ustawienia i ekran sprawdzane po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, seed, meta, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const IKE = acc(2, 'Moje IKE', { wrapper: 'IKE' }), IKZE = acc(3, 'Moje IKZE', { wrapper: 'IKZE' })
const reopen = async (page: Page) => { await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /IKE\/IKZE/) }

test('A14: przelew 20 000 zł na IKE – „do potwierdzenia (1)” i 20 000 zł wykorzystania; po oznaczeniu jako przeniesienie 0 zł; IKZE 2018 bez limitu: zwrot 0 z komunikatem', async ({ page }) => {
  await start(page, { accounts: [IKE, IKZE], tx: [
    { id: 1, ...tx(IKE.key, '2026-02-01', 'TRANSFER', { amount: 20000 }) },
    { id: 2, ...tx(IKZE.key, '2018-05-01', 'DEPOSIT', { amount: 5000 }) }] })
  await tab(page, /IKE\/IKZE/)
  const paid = page.locator('[data-paid="IKE"]')
  // na telefonie wiersze limitów są zwinięte (16): dopisek widać już w zwiniętym wierszu, szczegóły po rozwinięciu
  const expand = () => page.locator('table.collapse tr', { has: paid }).locator('button.exp').click()
  await expect(page.locator('[data-pending-sum="IKE"]')).toBeVisible()
  await expect(page.locator('[data-pending-sum="IKE"]')).toContainText('do potwierdzenia (1)')
  await expand()
  await expect(paid).toContainText(/20\s000,00 zł/)
  await expect(page.locator('[data-pending="IKE"]')).toContainText(/do potwierdzenia \(1\): przelew 20\s000,00 zł/)
  await expect(page.locator('[data-no-limit="2018"]')).toContainText('Brak limitu dla roku 2018')
  await expect(page.locator('.kpi', { hasText: 'Zwrot podatku z wpłat na IKZE' })).toContainText('0,00 zł')

  await page.getByLabel(/Przelew z 01\.02\.2026 na Moje IKE/).selectOption('przeniesienie')
  await expect(page.locator('[data-pending="IKE"]')).toHaveCount(0)
  await expect(page.locator('[data-pending-sum="IKE"]')).toHaveCount(0)
  expect(await meta(page, 'wrapperFlows')).toEqual({ 'id:1': 'przeniesienie' })
  await reopen(page)
  await expect(page.locator('[data-pending-sum="IKE"]')).toHaveCount(0)
  await expand()
  await expect(paid).toContainText('0,00 zł')
  await expect(paid).not.toContainText(/20\s000/)
  await expect(page.locator('[data-pending="IKE"]')).toHaveCount(0)
  await expect(page.getByLabel(/Przelew z 01\.02\.2026 na Moje IKE/)).toHaveValue('przeniesienie')
})

test('A06: 30 000 zł w 2026 r. – przy stawce 8,5% najpierw IKE 28 260 zł, potem IKZE 1740 zł; przy 32% najpierw IKZE 11 304 zł; lata do emerytury wspólne z kalkulatorem', async ({ page }) => {
  await start(page, { accounts: [IKE, IKZE], meta: [{ key: 'pitRate', value: 0.085 }] })
  await tab(page, /IKE\/IKZE/)
  const card = page.locator('.card', { has: page.getByRole('heading', { name: /Gdzie wpłacać/ }) })
  await card.locator('select').first().selectOption('2026')
  await card.getByLabel('Kwota na rok (zł)').fill('30000')
  const rows = card.locator('[data-alloc]')
  await expect(rows.nth(0)).toContainText('1. IKE')
  await expect(rows.nth(0)).toContainText(/28\s260,00 zł/)
  await expect(rows.nth(0)).toContainText('przy stawce 8,5% i 20 latach z 1000 zł: IKE 4660,96 zł')
  await expect(rows.nth(1)).toContainText('2. IKZE')
  await expect(rows.nth(1)).toContainText('1740,00 zł')

  await page.getByRole('spinbutton', { name: 'Lata do emerytury' }).fill('30'); await page.getByRole('spinbutton', { name: 'Lata do emerytury' }).press('Enter') // #229: zapis po Enter albo wyjściu z pola
  await expect.poll(() => meta(page, 'retireYears')).toBe(30)
  await page.locator('.card', { hasText: 'Moja stawka podatku' }).locator('select').selectOption({ label: 'Skala 32%' })
  await expect.poll(() => meta(page, 'pitRate')).toBe(0.32)
  await reopen(page)
  await card.locator('select').first().selectOption('2026')
  await card.getByLabel('Kwota na rok (zł)').fill('30000')
  await expect(rows.nth(0)).toContainText('1. IKZE')
  await expect(rows.nth(0)).toContainText(/11\s304,00 zł/)
  await expect(rows.nth(0)).toContainText('przy stawce 32% i 30 latach')
  await expect(rows.nth(1)).toContainText(/18\s696,00 zł/)
  // kalkulator korzysta z tego samego horyzontu
  await expect(page.locator('.card', { has: page.getByRole('heading', { name: /Co jeśli zainwestuję/ }) }).getByLabel('Lata', { exact: true })).toHaveValue('30')
})

/** #195 wariant B: zapisana decyzja o przelewie ma pierwszeństwo – podobny wypływ dopisany później nie usuwa jej z ekranu ani z sumy. */
for (const [A, name] of [[IKE, 'IKE'], [IKZE, 'IKZE']] as const) for (const day of ['02', '05']) {
  test(`#195: ${name} – wpływ 5000 zł oznaczony „wpłata”, potem wypływ 5000 zł z tego samego rachunku ${day}.02: po przeładowaniu wpłacono 5000 zł i decyzja widoczna`, async ({ page }) => {
    await start(page, { accounts: [IKE, IKZE], meta: [{ key: 'pitRate', value: 0.12 }], tx: [{ id: 1, ...tx(A.key, '2026-02-01', 'TRANSFER', { amount: 5000 }) }] })
    await tab(page, /IKE\/IKZE/)
    const paid = page.locator(`[data-paid="${name}"]`)
    const expand = () => page.locator('table.collapse tr', { has: paid }).locator('button.exp').click()
    const select = page.getByLabel(new RegExp(`Przelew z 01\\.02\\.2026 na Moje ${name}`))
    await select.selectOption('wpłata')
    await expect.poll(() => meta(page, 'wrapperFlows')).toEqual({ 'id:1': 'wpłata' })
    await expand()
    await expect(paid).toContainText('5000,00 zł')

    // niezależny przelew wychodzący dopisany później, bez oznaczenia zwrotu
    await seed(page, { tx: [{ id: 2, ...tx(A.key, `2026-02-${day}`, 'TRANSFER', { amount: -5000 }) }] })
    await tab(page, /IKE\/IKZE/)
    await expand()
    await expect(paid).toContainText('5000,00 zł')
    await expect(page.locator(`[data-pending="${name}"]`)).toHaveCount(0)
    await expect(select).toHaveValue('wpłata')
    await expect(page.locator('[data-flow-pair]')).toHaveCount(0) // ten sam rachunek to nie druga strona przelewu
    expect(await meta(page, 'wrapperFlows')).toEqual({ 'id:1': 'wpłata' })
    if (name === 'IKZE') await expect(page.locator('.kpi', { hasText: 'Zwrot podatku z wpłat na IKZE' })).toContainText('600,00 zł')
  })
}

test('#195: wypływ z drugiego rachunku IKE dzień po oznaczonej wpłacie – decyzja zostaje, przy przelewie jest informacja o możliwej drugiej stronie; zmiana na „do potwierdzenia” łączy obie strony', async ({ page }) => {
  const IKE2 = acc(4, 'IKE podkonto', { wrapper: 'IKE' })
  await start(page, { accounts: [IKE, IKE2], meta: [{ key: 'wrapperFlows', value: { 'id:1': 'wpłata' } }], tx: [
    { id: 1, ...tx(IKE.key, '2026-02-01', 'TRANSFER', { amount: 5000 }) },
    { id: 2, ...tx(IKE2.key, '2026-02-02', 'TRANSFER', { amount: -5000 }) }] })
  await tab(page, /IKE\/IKZE/)
  const paid = page.locator('[data-paid="IKE"]')
  await page.locator('table.collapse tr', { has: paid }).locator('button.exp').click()
  await expect(paid).toContainText('5000,00 zł')
  const select = page.getByLabel(/Przelew z 01\.02\.2026 na Moje IKE/)
  await expect(select).toHaveValue('wpłata')
  const hint = page.locator('[data-flow-pair="id:1"]')
  await expect(hint).toContainText(/Możliwa druga strona: wypływ 5000,00 zł z „IKE podkonto” z 02\.02\.2026/)
  // skutek przed zmianą: kwota w limicie i do potwierdzenia
  await expect(page.locator('[data-flow-preview="id:1"]')).toContainText('wykorzystanie limitu z historii: 5000,00 zł → 0,00 zł · do potwierdzenia: bez zmian (0,00 zł)')
  // wskazówka mieści się w ekranie telefonu
  expect(await hint.evaluate(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth })).toBe(true)

  // poprawienie oznaczenia: bez decyzji obie strony tworzą przelew wewnętrzny – nie jest wpłatą
  await select.selectOption('')
  await expect.poll(() => meta(page, 'wrapperFlows')).toEqual({})
  await expect(paid).toContainText('0,00 zł')
  await expect(paid).not.toContainText('5000')
  await expect(page.locator('#przelewy-ike')).toHaveCount(0)
})
