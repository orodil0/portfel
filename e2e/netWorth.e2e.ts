/** M4: karta „Majątek netto” i „Dostępne środki” na pulpicie. Dane fikcyjne. */
import { test, expect, start, seed, tab, localIso, acc, tx } from './helpers'

const saving = (id: string, name: string, amount: number, extra: Record<string, unknown> = {}) =>
  ({ id, kind: 'saving', type: 'konto oszczędnościowe', name, currency: 'PLN', balances: [{ date: localIso(3), amount }], ...extra })

test('bez wpisów majątku karty nie ma; z wpisami: suma, składniki, dostępne środki, a wartość portfela bez zmian', async ({ page }) => {
  const data = { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', '2025-03-03', 'DEPOSIT', { amount: 10000 })] }
  await start(page, data)
  await expect(page.locator('.hero .big')).toContainText('10 000,00 zł')
  await expect(page.locator('[data-networth]')).toHaveCount(0)
  await seed(page, { wealth: [saving('a', 'Poduszka', 25000), saving('b', 'Lokata', 40000, { type: 'lokata', until: localIso(-90) }),
    { id: 'c', kind: 'loan', type: 'prywatna pożyczka', name: 'Pożyczka', currency: 'PLN', principal: 3000, start: localIso(3), rates: [], installments: 'równe', overpayments: [], balances: [] }] })
  const card = page.locator('[data-networth]')
  await expect(card.locator('[data-networth-total]')).toHaveText('72 000,00 zł')
  await expect(card.locator('[data-part=investments]')).toContainText('10 000,00 zł')
  await expect(card.locator('[data-part=savings]')).toContainText('65 000,00 zł')
  await expect(card.locator('[data-part=loans]')).toContainText('−3000,00 zł')
  const free = page.locator('[data-available]')
  await expect(free.locator('b')).toHaveText('35 000,00 zł')
  await expect(free.locator('[data-locked]')).toContainText('40 000,00 zł')
  await expect(page.locator('.hero .big')).toContainText('10 000,00 zł')
  await card.getByRole('link', { name: /Oszczędności, nieruchomości/ }).click()
  await expect(page.locator('#oszczednosci')).toBeInViewport()
})

test('zmiana od początku roku i wykres liczą się tylko od dnia, od którego znane są wszystkie składniki', async ({ page }) => {
  const year = +localIso(0).slice(0, 4)
  await start(page, { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', `${year - 2}-03-03`, 'DEPOSIT', { amount: 10000 })] })
  await seed(page, { wealth: [saving('a', 'Poduszka', 0, { balances: [{ date: `${year - 2}-05-01`, amount: 20000 }, { date: localIso(0), amount: 25000 }] })] })
  const history = page.locator('[data-networth-history]')
  await expect(history).toContainText('Od początku roku')
  await expect(history.locator('[data-networth-change]')).toHaveText('+5000,00 zł')
  await expect(history.locator('svg')).toBeVisible()
  await seed(page, { wealth: [saving('b', 'Nowe konto', 1000, { balances: [{ date: localIso(0), amount: 1000 }] })] })
  await expect(history).toContainText('z co najmniej dwóch dni')
})

test('sam majątek, bez rachunku: karta na pulpicie, przypomnienie o kopii i ekran startowy pod spodem', async ({ page }) => {
  await start(page, { accounts: [], tx: [] })
  await expect(page.locator('#przypomnienie-kopia')).toHaveCount(0)
  await seed(page, { wealth: [saving('a', 'Poduszka', 25000)] })
  await expect(page.locator('[data-networth-total]')).toHaveText('25 000,00 zł')
  await expect(page.locator('[data-available] b')).toHaveText('25 000,00 zł')
  await expect(page.locator('#przypomnienie-kopia')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pulpit')
})
