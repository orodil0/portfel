/** #72 w przeglądarce: importy uruchomione jednocześnie w dwóch kartach nie gubią przypisań rachunków, a sprzeczne wybory przerywają zapis. */
import { test, expect, start, state, meta, importFiles, acc, tab, type State } from './helpers'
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

/**
 * #72 (audyt f73a015): rachunek z pliku powstaje w jednej karcie po tym, jak druga wyświetliła pytanie i wskazała inny cel.
 * Druga karta nie może zapisać operacji na rachunku innym niż wybrany: zatrzymuje zapis i pokazuje aktualne cele.
 */
const X = 'X|1'
const deposit = (amount: number, day = '2026-03-01') => `${day};X;1;DEPOSIT;;;;PLN;;${amount}\n`
const saved = async (page: Page) => (await state(page)).tx.map(t => [t.account, t.amount]).sort((a, b) => Number(a[1]) - Number(b[1]) || String(a[0]).localeCompare(String(b[0])))
/** Zapisane operacje widoczne na ekranie „Transakcje” po ponownym otwarciu aplikacji: [rachunek, kwota] z wierszy tabeli. */
async function onScreen(page: Page, expected: [string, string][]) {
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  await tab(page, /Transakcje/)
  for (const [label, amount] of expected) await expect(page.getByRole('button', { name: new RegExp(`Edytuj: Wpłata z .*, ${label}$`) }).filter({ hasText: `${amount},00 PLN` })).toHaveCount(1)
  await expect(page.getByRole('button', { name: /Edytuj: Wpłata z/ })).toHaveCount(expected.length)
}

for (const same of [false, true]) {
  const second700 = same ? 500 : 700, kind = same ? 'identyczny plik' : 'różne kwoty'

  test(`#72 ${kind}: pierwsza karta tworzy osobny X, druga wybrała A – druga zatrzymana, pokazuje aktualne cele, po ponownym wyborze zapis zgodny z wyborem (także po przeładowaniu)`, async ({ page, context }) => {
    await start(page, { accounts: [A] })
    const second = await context.newPage()
    await second.goto('./')
    const go1 = await stage(page, 'x1.csv', deposit(500), X)
    const go2 = await stage(second, 'x2.csv', deposit(second700, same ? '2026-03-01' : '2026-03-03'), A.key)
    await go1.click()
    await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
    const before = await state(page)
    await go2.click()
    // druga karta: nic nie zapisano, nowe pytanie z informacją o powstałym rachunku i aktualnymi celami
    await expect(second.getByText(/rachunki zmieniły się od wyświetlenia pytania/)).toBeVisible()
    const held = second.locator('.held').first()
    await expect(held.getByText(/rachunek wskazany w pliku powstał w aplikacji/)).toBeVisible()
    await expect(held.locator('[data-appeared]')).toContainText(same ? 'Wierszy tego pliku zapisanych już na nim: 1' : 'Żaden wiersz tego pliku nie jest jeszcze na nim zapisany')
    await expect(held.locator('select option')).toHaveText([/Na rachunku z pliku: X/, /Dopisz do: Ręczny A/])
    expect(await state(page)).toEqual(before)
    expect(await saved(page)).toEqual([[X, 500]])
    // świadomy ponowny wybór A
    await held.locator('select').selectOption(A.key)
    await held.getByRole('button', { name: 'Zaimportuj' }).click()
    await expect(second.locator('.held')).toHaveCount(0)
    if (same) {
      // ten sam wiersz jest już na X: bez jawnego potwierdzenia odrębności nie zapisuje się drugi raz
      await expect(second.getByText(/0 nowych transakcji.*1 pominięto jako zapisane na innym rachunku/)).toBeVisible()
      expect(await saved(page)).toEqual([[X, 500]])
      await onScreen(second, [['X …1', '500']])
    } else {
      await expect(second.getByText(/1 nowych transakcji/)).toBeVisible()
      expect(await saved(page)).toEqual([[X, 500], [A.key, 700]])
      expect(await meta(page, 'accountAliases')).toEqual({ [X]: A.key })
      await onScreen(second, [['X …1', '500'], ['Ręczny A', '700']])
    }
    // ponowny import drugiego pliku po przeładowaniu: bez pytania, bez nowych wpisów
    const settled = await saved(second)
    await importFiles(second, [{ name: 'x2.csv', text: H + deposit(second700, same ? '2026-03-01' : '2026-03-03') }])
    await expect(second.getByText(/0 nowych transakcji/)).toBeVisible()
    expect(await saved(second)).toEqual(settled)
    await second.close()
  })

  test(`#72 ${kind}: odwrotna kolejność (pierwsza karta: A, druga: osobny X) – druga zatrzymana, nic nie zapisuje (także po przeładowaniu)`, async ({ page, context }) => {
    await start(page, { accounts: [A] })
    const second = await context.newPage()
    await second.goto('./')
    const go1 = await stage(page, 'x1.csv', deposit(500), A.key)
    const go2 = await stage(second, 'x2.csv', deposit(second700, same ? '2026-03-01' : '2026-03-03'), X)
    await go1.click()
    await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
    const before = await state(page, ['importFailures'])
    await go2.click()
    await expect(second.getByText(/inny import przypisał rachunek X\|1 z pliku.*Nic nie zapisano/)).toBeVisible()
    const after = await state(page, ['importFailures'])
    expect(after.tx).toEqual(before.tx)
    expect(after.accounts).toEqual(before.accounts)
    expect(await saved(page)).toEqual([[A.key, 500]])
    expect(await meta(page, 'accountAliases')).toEqual({ [X]: A.key })
    await onScreen(second, [['Ręczny A', '500']])
    await second.close()
  })
}

/** Uzbraja błąd zapisu w podanej tabeli (prawdziwa IndexedDB): każda próba dodania, zmiany albo usunięcia wiersza kończy się wyjątkiem. */
const fault = (page: Page, store: string | null) => page.evaluate(store => {
  const w = window as any, P = IDBObjectStore.prototype as any
  w.__faultOrig ??= { add: P.add, put: P.put, delete: P.delete }
  w.__faultHits = 0
  for (const op of ['add', 'put', 'delete']) P[op] = store === null ? w.__faultOrig[op] : function (this: IDBObjectStore, ...a: unknown[]) {
    if (this.name === store) { w.__faultHits++; throw new DOMException('wymuszony błąd zapisu', 'UnknownError') }
    return w.__faultOrig[op].apply(this, a)
  }
}, store)
const hits = (page: Page) => page.evaluate(() => (window as any).__faultHits as number)

const FILE = '2026-03-01;X;1;DEPOSIT;;;;PLN;;1000\n2026-03-02;X;1;BUY;ABC;2;100;PLN;1;\n2026-03-03;X;1;DIVIDEND;ABC;;;PLN;;7\n'
const OLD = { account: A.key, date: '2026-01-05T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 50, source: 'manual' }
const CASES: { name: string; seed: State; must: string[]; run: (page: Page) => Promise<void> }[] = [
  { name: 'dopisanie do rachunku wybranego na karcie', seed: { accounts: [A], tx: [OLD] }, must: ['tx', 'meta'],
    run: async (page: Page) => { await (await stage(page, 'plik.csv', FILE, A.key)).click() } },
  { name: 'nowy rachunek zakładany z pliku', seed: {}, must: ['tx', 'accounts'],
    run: async (page: Page) => { await importFiles(page, [{ name: 'plik.csv', text: H + FILE }]) } },
]
for (const c of CASES) test(`#8/#72: błąd zapisu w dowolnej tabeli podczas importu (${c.name}) niczego nie zostawia – pełny stan z ustawieniami bez zmian; ponowienie bez błędu zapisuje całość`, async ({ page }) => {
  await start(page, c.seed)
  const before = await state(page)
  const written: string[] = []
  /** Stan bez rejestru problemów: przerwany import zostawia w nim jedynie wpis o błędzie pliku (sprawdzany tutaj). */
  const data = async () => { const s = await state(page); for (const i of s.issues) expect(i, 'wpis rejestru po przerwanym imporcie').toMatchObject({ file: 'plik.csv', level: 'error', status: 'open', reason: expect.stringContaining('wymuszony błąd zapisu') }); return { ...s, issues: [] } }
  for (const store of ['tx', 'raw', 'accounts', 'meta', 'issues', 'prices', 'snapshots', 'valuations']) {
    await tab(page, /Więcej/)
    await fault(page, store)
    await c.run(page)
    // import kończy się komunikatem: błędem albo (gdy tabela nie bierze udziału w zapisie) powodzeniem
    await expect(page.getByText(/wymuszony błąd zapisu|nowych transakcji/).first()).toBeVisible()
    const n = await hits(page)
    await fault(page, null)
    // 05: po udanym imporcie aplikacja zamyka wpis „cały plik” z wcześniejszej nieudanej próby; błąd samego zamknięcia nie cofa zapisanego importu
    const closingOnly = store === 'issues' && await page.getByText(/nowych transakcji/).count() > 0
    if (n === 0 || closingOnly) {
      // ta tabela nie jest zapisywana przy takim imporcie: import się udał – wracamy do stanu wyjściowego przed kolejną fazą
      expect((await state(page)).tx.length, `tabela ${store} bez zapisu: import powinien się udać`).toBe(before.tx.length + 3)
      await page.evaluate(() => new Promise<void>(res => { indexedDB.deleteDatabase('portfel').onsuccess = () => res() }))
      await start(page, c.seed)
      expect(await state(page)).toEqual(before)
      continue
    }
    written.push(store)
    expect(await data(), `błąd zapisu w tabeli ${store}: stan po przerwanym imporcie`).toEqual(before)
    await page.reload() // po ponownym otwarciu też nic z przerwanego importu
    expect(await data(), `błąd zapisu w tabeli ${store}: stan po ponownym otwarciu`).toEqual(before)
  }
  test.info().annotations.push({ type: 'tabele z wymuszonym błędem', description: written.join(', ') })
  expect(written).toEqual(expect.arrayContaining(c.must))
  await tab(page, /Więcej/)
  await c.run(page)
  await expect(page.getByText(/3 nowych transakcji/)).toBeVisible()
  const after = await state(page)
  expect(after.tx.slice(before.tx.length).map(t => t.type)).toEqual(['DEPOSIT', 'BUY', 'DIVIDEND'])
  expect(new Set(after.tx.slice(before.tx.length).map(t => t.account)).size).toBe(1)
})

test('#72 (audyt po #150): ten sam plik na dwóch kartach, wybór A w pierwszej i B w drugiej, zatwierdzone po kolei – druga karta nie zapisuje i wyjaśnia', async ({ page, context }) => {
  await start(page, { accounts: [A, B] })
  const second = await context.newPage()
  await second.goto('./')
  const ROW = '2026-03-01;X;1;DEPOSIT;;;;PLN;;100\n'
  const go1 = await stage(page, 'x.csv', ROW, A.key)
  const go2 = await stage(second, 'x.csv', ROW, B.key) // pytanie wyświetlone, zanim pierwsza karta zapisała
  await go1.click()
  await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
  const before = await state(page)
  await second.bringToFront()
  await go2.click()
  await expect(second.getByText(/inny import przypisał rachunek X\|1 z pliku.*Nic nie zapisano/)).toBeVisible()
  // jedyny ślad przerwanego importu to wpis o pliku w rejestrze problemów
  const after = await state(page)
  expect(after.issues.map(i => i.file)).toEqual(['x.csv'])
  expect({ ...after, issues: [] }).toEqual({ ...before, issues: [] })
  expect(before.tx.map(t => [t.account, t.amount])).toEqual([[A.key, 100]])
  expect(await meta(page, 'accountAliases')).toEqual({ 'X|1': A.key })
  await second.close()
})
