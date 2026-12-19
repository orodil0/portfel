/** #72 w przeglądarce: importy uruchomione jednocześnie w dwóch kartach nie gubią przypisań rachunków, a sprzeczne wybory przerywają zapis. */
import { test, expect, start, state, meta, importFiles, acc } from './helpers'
import type { Page } from '@playwright/test'

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const A = acc(1, 'Ręczny A'), B = acc(2, 'Ręczny B')
/** Wybiera plik, czeka na kartę wyboru rachunku i ustawia rachunek docelowy – bez kliknięcia „Zaimportuj”. */
async function stage(page: Page, name: string, text: string, target: string) {
  await importFiles(page, [{ name, text: H + text }])
  const held = page.locator('.held').first()
  await held.locator('select').selectOption(target)
  return held.getByRole('button', { name: 'Zaimportuj' })
}

test('dwie karty, dwa pliki, niezależne przypisania X → A i Y → B: oba zostają, obie operacje zapisane (3 powtórzenia)', async ({ page, context }) => {
  await start(page, { accounts: [A, B] })
  const second = await context.newPage()
  await second.goto('./')
  const aliases: Record<string, string> = {}, rows: [string, number][] = []
  for (let i = 1; i <= 3; i++) {
    const go1 = await stage(page, `x${i}.csv`, `2026-03-01;X;${i};DEPOSIT;;;;PLN;;${100 + i}\n`, A.key)
    const go2 = await stage(second, `y${i}.csv`, `2026-03-02;Y;${i};DEPOSIT;;;;PLN;;${200 + i}\n`, B.key)
    await Promise.all([go1.click(), go2.click()])
    await expect(page.locator('.held')).toHaveCount(0)
    await expect(second.locator('.held')).toHaveCount(0)
    await expect(page.getByText(new RegExp(`x${i}\\.csv|1 nowych transakcji`)).first()).toBeVisible()
    aliases[`X|${i}`] = A.key; aliases[`Y|${i}`] = B.key
    rows.push([A.key, 100 + i], [B.key, 200 + i])
    await expect.poll(async () => (await state(page)).tx.length, { message: `powtórzenie ${i}` }).toBe(rows.length)
    expect(await meta(page, 'accountAliases'), `powtórzenie ${i}`).toEqual(aliases)
  }
  expect((await state(page)).tx.map(t => [t.account, t.amount]).sort()).toEqual(rows.sort())
  await second.close()
})

test('dwie karty, ten sam rachunek z pliku przypisany sprzecznie: żadna operacja nie trafia na rachunek inny niż wybrany; nakładające się zapisy przerywają przegrany import', async ({ page, context }) => {
  await start(page, { accounts: [A, B] })
  const second = await context.newPage()
  await second.goto('./')
  const go1 = await stage(page, 'x.csv', '2026-03-01;X;1;DEPOSIT;;;;PLN;;100\n', A.key)
  const go2 = await stage(second, 'x2.csv', '2026-03-05;X;1;DEPOSIT;;;;PLN;;999\n', B.key)
  await Promise.all([go1.click(), go2.click()])
  const done = /1 nowych transakcji/, stopped = /inny import przypisał rachunek X\|1 z pliku.*Nic nie zapisano/
  await expect(page.getByText(done).or(page.getByText(stopped))).toBeVisible()
  await expect(second.getByText(done).or(second.getByText(stopped))).toBeVisible()
  const ok1 = await page.getByText(done).count() > 0, ok2 = await second.getByText(done).count() > 0
  const s = await state(page), alias = await meta(page, 'accountAliases')
  const saved = s.tx.map(t => [t.account, t.amount]).sort((x, y) => Number(x[1]) - Number(y[1]))
  if (ok1 && ok2) {
    // karty zapisały jedna po drugiej: każda operacja trafiła tam, gdzie wskazał jej wybór, a mapa pamięta późniejszy
    expect(saved).toEqual([[A.key, 100], [B.key, 999]])
    expect([A.key, B.key]).toContain(alias['X|1'])
  } else {
    // zapisy zaszły na siebie: przegrany import jest przerwany z komunikatem, bez operacji
    await expect((ok1 ? second : page).getByText(stopped)).toBeVisible()
    expect(saved).toEqual([ok1 ? [A.key, 100] : [B.key, 999]])
    expect(alias).toEqual({ 'X|1': ok1 ? A.key : B.key })
  }
  await second.close()
})
