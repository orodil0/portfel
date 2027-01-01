/** Wspólne narzędzia testów w przeglądarce. Wszystkie dane są fikcyjne. */
import { test as base, expect, type Page, type BrowserContext } from '@playwright/test'

export { expect }
export type Rows = Record<string, unknown>[]
export type State = Record<string, Rows>

const STORES = ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'meta', 'issues', 'valuations', 'wealth']
/** Pamięć podręczna odtwarzalna z sieci – poza porównaniem stanu (jak CACHE_KEYS w src/core/backup.ts). */
const CACHE = ['fx', 'feedIndex', 'feed:', 'hicp:', 'quotesRefreshed', 'quotesPending']
const isCache = (k: string) => CACHE.some(c => (c.endsWith(':') ? k.startsWith(c) : k === c))

/**
 * #323: „dziś” wszystkich testów – jedna data dla strony i dla danych testów, więc wynik nie zależy od dnia uruchomienia.
 * Zegar strony startuje od tej chwili i biegnie dalej (kolejne zapisy mają kolejne znaczniki czasu). Przesuwamy tylko `Date`:
 * liczniki i klatki zostają prawdziwe (zegar Playwrighta je zastępuje i testy układu przestają przechodzić). Test, któremu potrzebny inny dzień, ustawia `page.clock` sam; przełom roku sprawdza yearTurn.e2e.ts.
 */
export const NOW = new Date('2026-12-30T12:00:00+01:00')

/** Ustawia na stronach tego kontekstu „teraz” = `NOW` + czas od otwarcia. Dla testów, które same tworzą kontekst przeglądarki. */
export const shiftClock = (ctx: BrowserContext) => ctx.addInitScript(offset => {
  const Real = Date, now = () => Real.now() + offset
  window.Date = new Proxy(Real, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self),
    apply: () => new Real(now()).toString(),
    get: (target, key, self) => (key === 'now' ? now : Reflect.get(target, key, self)),
  })
}, NOW.getTime() - Date.now())

export interface Net { /** Żądania poza aplikacją (zablokowane). */ external: string[]; /** Żądania pliku notowań (odpowiedź 404, czyli „brak notowań”). */ feed: string[] }

/** Sieć pod kontrolą: nic nie wychodzi poza serwer testowy, plik notowań odpowiada 404. */
export async function controlNetwork(ctx: BrowserContext): Promise<Net> {
  const net: Net = { external: [], feed: [] }
  await ctx.route(u => u.hostname !== 'localhost', r => { net.external.push(r.request().url()); return r.abort() })
  await ctx.route(u => u.hostname === 'localhost' && u.pathname.includes('/data/q/'), r => { net.feed.push(r.request().url()); return r.fulfill({ status: 404, body: '' }) })
  return net
}

/** Publiczne źródła danych, z którymi aplikacja może próbować się łączyć (kursy NBP, inflacja Eurostatu). */
export const KNOWN_HOSTS = ['api.nbp.pl', 'ec.europa.eu']
/** Adresy spoza listy znanych źródeł, do których aplikacja próbowała się połączyć. */
export const unknownHosts = (net: Net) => [...new Set(net.external.map(u => new URL(u).hostname))].filter(h => !KNOWN_HOSTS.includes(h))

export const test = base.extend<{ net: Net; errors: string[]; today: void }>({
  today: [async ({ context }, use) => { await shiftClock(context); await use() }, { auto: true }],
  net: [async ({ context }, use) => { await use(await controlNetwork(context)) }, { auto: true }],
  errors: [async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await use(errors)
    expect(errors, 'błędy JavaScript na stronie').toEqual([])
  }, { auto: true }],
  // każdy test pilnuje, by aplikacja nie łączyła się z adresem spoza listy znanych źródeł
  page: async ({ page, net }, use) => { await use(page); expect(unknownHosts(net), 'połączenia z nieznanymi adresami').toEqual([]) },
})

/** Otwiera aplikację i czeka, aż utworzy bazę. */
export async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.app')).toBeVisible()
  // karta „Do zrobienia” pokazuje domyślnie tylko najpilniejszą sprawę; testy pojedynczych spraw widzą wszystkie (zwijanie sprawdza todo.e2e.ts)
  await page.evaluate(() => { if (!sessionStorage.getItem('portfel:todo')) sessionStorage.setItem('portfel:todo', 'all') })
}

/** Wpisuje wiersze wprost do IndexedDB i otwiera aplikację od nowa (jak ponowne uruchomienie). */
export async function seed(page: Page, data: State) {
  await page.evaluate(data => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => {
      const d = rq.result, names = Object.keys(data), t = d.transaction(names, 'readwrite')
      for (const n of names) for (const row of data[n]) t.objectStore(n).put(row)
      t.oncomplete = () => { d.close(); res() }
      t.onerror = () => rej(t.error)
    }
    rq.onerror = () => rej(rq.error)
  }), data)
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
}

/** Otwiera aplikację z zaakceptowanym ekranem powitalnym i podanymi danymi. */
export async function start(page: Page, data: State = {}) {
  await open(page)
  await seed(page, { ...data, meta: [{ key: 'accepted', value: true }, ...(data.meta ?? [])] })
}

export const read = (page: Page, store: string) => page.evaluate(store => new Promise<Record<string, any>[]>((res, rej) => {
  const rq = indexedDB.open('portfel')
  rq.onsuccess = () => {
    const d = rq.result, r = d.transaction(store).objectStore(store).getAll()
    r.onsuccess = () => { d.close(); res(r.result) }
    r.onerror = () => rej(r.error)
  }
  rq.onerror = () => rej(rq.error)
}), store)

export const meta = async (page: Page, key: string) => (await read(page, 'meta')).find(m => m.key === key)?.value

/** Pełny stan bazy do porównań: wszystkie tabele, bez pamięci podręcznej i bez podanych kluczy ustawień. */
export async function state(page: Page, skipMeta: string[] = []): Promise<State> {
  const out: State = {}
  for (const s of STORES) out[s] = await read(page, s)
  out.meta = out.meta.filter(m => !isCache(String(m.key)) && !skipMeta.includes(String(m.key))).sort((a, b) => String(a.key).localeCompare(String(b.key)))
  return out
}

/** Części zakładki „Podatki” (przełącznik pod nagłówkiem). */
const TAX_PARTS = { 'Podatek': 'PIT-38', 'Optymalizuj': 'Co jeśli sprzedam', 'IKE/IKZE': 'IKE/IKZE/OKI' } as const
/**
 * Przejście do widoku. Pasek ma pięć zakładek (Pulpit, Pozycje, Analizy, Podatki, Historia), „Dane i ustawienia” otwiera ⚙ w nagłówku.
 * Nazwy sprzed zmiany nawigacji (06) nadal działają i prowadzą tam, gdzie przeniesiono ich treść:
 * Portfel → Pulpit, Podatek / Optymalizuj / IKE/IKZE → część zakładki Podatki, Transakcje → Historia, Więcej → ⚙.
 * Oszczędności, nieruchomości i zobowiązania: /Majątek/ (część widoku Pozycje).
 * Sekcje dawnego „Portfela” są teraz w trzech widokach – po pozycje i mapę wejdź w /Pozycje/, po wynik, dywidendy i strukturę w /Analizy/.
 */
export async function tab(page: Page, name: RegExp) {
  if (name.test('Więcej') || name.test('Dane i ustawienia')) return page.locator('header').getByRole('button', { name: 'Dane i ustawienia' }).click()
  const bar = page.locator('.tabbar')
  for (const [old, part] of Object.entries(TAX_PARTS)) if (name.test(old) || name.test(part)) {
    await bar.getByRole('button', { name: 'Podatki' }).click()
    // bez danych przełącznika części nie ma – widok pokazuje tylko „Najpierw dodaj dane”
    const sw = page.locator('[data-tax-parts]').getByRole('button', { name: part, exact: true })
    if (await sw.count()) await sw.click()
    return
  }
  // Pozycje mają dwie części: /Pozycje/ otwiera inwestycje, /Majątek/ – oszczędności, nieruchomości i zobowiązania
  // /Mapa/ otwiera inwestycje w części „Mapa” (mapa rachunków i mapa wyników), /Pozycje/ zostawia wybraną część (domyślnie „Lista”)
  if (name.test('Majątek') || name.test('Pozycje') || name.test('Mapa')) {
    await bar.getByRole('button', { name: 'Pozycje' }).click()
    await page.locator('[data-pos-parts]').getByRole('button', { name: name.test('Majątek') ? 'Majątek' : 'Inwestycje', exact: true }).click()
    if (name.test('Mapa')) await page.locator('[data-pos-mode]').getByRole('button', { name: 'Mapa', exact: true }).click()
    return
  }
  const legacy = name.test('Portfel') ? /Pulpit/ : name.test('Transakcje') ? /Historia/ : name
  return bar.getByRole('button', { name: legacy }).click()
}

/** Wybór plików w karcie „Import plików” i uruchomienie importu. */
export async function importFiles(page: Page, files: { name: string; text: string }[]) {
  await tab(page, /Więcej/)
  await page.locator('input[type=file][multiple]').first().setInputFiles(files.map(f => ({ name: f.name, mimeType: 'text/csv', buffer: Buffer.from(f.text, 'utf8') })))
  await page.locator('.staged button.primary').click()
}

/** Podmienia sposób zapisu pliku kopii: okno „Zapisz jako” potwierdzone, anulowane, brak miejsca albo zwykły odnośnik (z blokadą pobrania lub bez). */
export type SaveMode = 'ok' | 'abort' | 'quota' | 'anchor' | 'blocked'
export const saveMode = (page: Page, m: SaveMode) => page.evaluate(m => {
  const w = window as any
  w.__orig ??= { click: HTMLAnchorElement.prototype.click }
  HTMLAnchorElement.prototype.click = m === 'blocked' ? function (this: HTMLAnchorElement) { if (!this.download) w.__orig.click.call(this) } : w.__orig.click
  w.__written = null
  const err = (name: string) => Object.assign(new Error(name), { name })
  w.showSaveFilePicker = m === 'abort' ? async () => { throw err('AbortError') }
    : m === 'quota' ? async () => ({ createWritable: async () => ({ write: async () => { throw err('QuotaExceededError') }, close: async () => {}, abort: async () => {} }) })
    : m === 'ok' ? async () => ({ createWritable: async () => ({ write: async (d: unknown) => { w.__written = d }, close: async () => {} }) })
    : undefined
}, m)
/** Treść pliku zapisanego przez potwierdzone okno „Zapisz jako”. */
export async function written(page: Page) {
  await page.waitForFunction(() => (window as any).__written != null)
  return JSON.parse(await page.evaluate(async () => { const d = (window as any).__written; return typeof d === 'string' ? d : await new Response(d).text() }))
}

export const acc = (n: number, label: string, extra: Record<string, unknown> = {}) => ({ key: `Test|${n}`, broker: 'Test', number: String(n), label, wrapper: 'Zwykły', wrapperSet: true, manual: true, currency: 'PLN', ...extra })
export const tx = (account: string, date: string, type: string, extra: Record<string, unknown> = {}) => ({ account, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...extra })

/** Dzień kalendarzowy sprzed `daysAgo` dni w strefie przeglądarki testowej (Europe/Warsaw) – ten sam „dzisiejszy dzień”, który widzi aplikacja (#202). */
export const localIso = (daysAgo: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date(NOW.getTime() - daysAgo * 86_400_000))
