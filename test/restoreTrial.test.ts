/** Audyt #20: próbne odtworzenie kopii i przeliczenie modelu na odizolowanych danych przed zastąpieniem aktywnej bazy. */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, exportAll, setMeta, getMeta } from '../src/db'
import { checkBackup } from '../src/core/backup'
import { resetFxSession } from '../src/core/fx'
import { symLabel } from '../src/core/assetId'
import { RestoreTrialError, TRIAL_PREFIX, cleanupTrials, restoreBackup, trialRestore } from '../src/restore'
import * as model from '../src/model'

const acc = (key: string) => ({ key, broker: key.split('|')[0], number: '1', label: key, wrapper: 'Zwykły' as const, manual: true, currency: 'PLN' })
const tx = (id: number, extra: Record<string, unknown> = {}) => ({ id, account: 'A|1', date: `2026-03-${String(id).padStart(2, '0')}T10:00:00.000Z`, type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 100 * id, source: 'csv', extId: `csv:${id}`, ...extra })
const v2 = (over: Record<string, unknown> = {}) => ({ app: 'portfel', version: 2, exportedAt: '2026-12-01T10:00:00.000Z', settings: {}, tx: [tx(1), tx(2)], accounts: [acc('A|1')], raw: [], snapshots: [], prices: [], losses: [], issues: [], valuations: [], ...over })
const trials = async () => (await Dexie.getDatabaseNames()).filter(n => n.startsWith(TRIAL_PREFIX))
/** Pełny eksport aktywnej bazy bez znacznika czasu. */
const dump = async () => { const e = await exportAll() as any; delete e.exportedAt; return JSON.parse(JSON.stringify({ ...e, meta: (await db.meta.toArray()).sort((a, b) => a.key.localeCompare(b.key)) })) }

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  for (const n of await trials()) await Dexie.delete(n)
  resetFxSession()
  // dane na urządzeniu przed odtworzeniem: inna wpłata i ustawienie
  await db.accounts.put(acc('L|1') as any)
  await db.tx.put({ ...tx(9, { account: 'L|1', extId: 'csv:lokalny' }) } as any)
  await setMeta('pitRate', 0.32)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('#20: próbne odtworzenie kopii', () => {
  it('dobra kopia: próba liczy model na osobnej bazie, potem dane są zastąpione; baza tymczasowa znika', async () => {
    const build = vi.spyOn(model, 'buildModel')
    const r = await restoreBackup(v2())
    expect(r).toMatchObject({ tx: 2, holdings: 0, notes: [] })
    expect((await db.tx.toArray()).map(t => t.extId)).toEqual(['csv:1', 'csv:2'])
    expect(await getMeta('pitRate', null)).toBeNull()
    expect(await trials()).toEqual([])
    expect(build.mock.calls.map(c => c[0]!.name.startsWith(TRIAL_PREFIX))).toEqual([true]) // model liczony tylko na bazie próbnej
  })

  it('próba nie dotyka aktywnej bazy: stan przed i po samej próbie jest identyczny', async () => {
    const before = await dump()
    const r = await trialRestore(v2())
    expect(r.tx).toBe(2)
    expect(await dump()).toEqual(before)
    expect(await trials()).toEqual([])
  })

  it('kopia, której nie da się przeliczyć: błąd próby z opisem, aktywna baza i ustawienia bez zmian, baza tymczasowa usunięta', async () => {
    const before = await dump()
    // wiersz przechodzi kontrolę pól, ale zatrzymuje przeliczenie – tu wymuszone błędem modelu
    vi.spyOn(model, 'buildModel').mockRejectedValueOnce(new Error('partia FIFO bez daty'))
    const p = restoreBackup(v2())
    await expect(p).rejects.toBeInstanceOf(RestoreTrialError)
    await expect(p).rejects.toThrow(/nie przeszła próby na osobnych danych \(przeliczenie\): partia FIFO bez daty/)
    expect(await dump()).toEqual(before)
    expect(await trials()).toEqual([])
  })

  it('wymuszony błąd zapisu do bazy próbnej: aktywna baza bez zmian, baza tymczasowa usunięta', async () => {
    const before = await dump()
    const put = vi.spyOn(Dexie.prototype as any, 'transaction').mockImplementationOnce(() => Promise.reject(new Error('ConstraintError: extId')))
    const p = restoreBackup(v2())
    await expect(p).rejects.toThrow(/zapis próbny\): ConstraintError/)
    put.mockRestore()
    expect(await dump()).toEqual(before)
    expect(await trials()).toEqual([])
  })

  it('zły plik odpada na kontroli pól – bez tworzenia bazy tymczasowej', async () => {
    const before = await dump()
    await expect(restoreBackup(v2({ settings: { txEdits: { 'csv:1': { date: null } } } }))).rejects.toThrow(/korekta wpisu csv:1/)
    await expect(restoreBackup({ app: 'inna' })).rejects.toThrow(/nie jest kopia/)
    expect(await dump()).toEqual(before)
    expect(await trials()).toEqual([])
  })

  it('brak kursów walut bez połączenia to uwaga, nie wada pliku: kopia zostaje odtworzona', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    const usd = v2({ tx: [tx(1), tx(2, { currency: 'USD' })] })
    const r = await restoreBackup(usd)
    expect(r.notes.join(' ')).toMatch(/kurs/i)
    expect((await db.tx.toArray()).map(t => t.currency)).toEqual(['PLN', 'USD'])
    expect(await trials()).toEqual([])
  })

  it('pozycja bez ceny to uwaga, nie wada pliku', async () => {
    const r = await trialRestore(v2({ tx: [tx(1), tx(2, { type: 'BUY', symbol: 'ABC', quantity: 2, price: 10, amount: 0 })] }))
    expect(r.holdings).toBe(1)
    expect(r.notes).toEqual([expect.stringMatching(/Pozycje bez ceny: 1/)])
  })

  it('starsza kopia: wybory „zostaw lokalne” są częścią próby – model liczy stan taki, jaki powstanie', async () => {
    await db.losses.put({ year: 2024, amount: 500, usedBefore: 0 } as any)
    const { settings: _s, losses: _l, issues: _i, valuations: _v, ...v1 } = v2()
    const seen: number[] = []
    const real = model.buildModel
    vi.spyOn(model, 'buildModel').mockImplementation(async src => { seen.push(await src!.losses.count(), (await src!.meta.get('pitRate'))?.value); return real(src) })
    await trialRestore({ ...v1, version: 1 }, { missing: 'keep', v1Settings: 'keep' })
    await trialRestore({ ...v1, version: 1 }, { missing: 'clear', v1Settings: 'defaults' })
    expect(seen).toEqual([1, 0.32, 0, undefined])
    expect(await db.losses.count()).toBe(1) // sama próba niczego nie zmienia
  })

  it('pamięć kursów z urządzenia jest w próbie, a kursy pobrane w próbie nie trafiają do aktywnej bazy', async () => {
    await setMeta('fx', { USD: { '2026-03-01': 4 } })
    let cache: unknown
    const real = model.buildModel
    vi.spyOn(model, 'buildModel').mockImplementation(async src => { cache = (await src!.meta.get('fx'))?.value; await src!.meta.put({ key: 'fx', value: { USD: { '2026-03-01': 9 } } }); return real(src) })
    await trialRestore(v2())
    expect(cache).toEqual({ USD: { '2026-03-01': 4 } })
    expect(await getMeta('fx', null)).toEqual({ USD: { '2026-03-01': 4 } })
  })

  it('nazwy aktywów (wspólne dla aplikacji) po próbie wracają do stanu aktywnej bazy', async () => {
    const pos = (name: string) => ({ symbol: '@AAA111', name, quantity: 1, price: 10, currency: 'PLN', value: 10, valueCurrency: 'PLN', cost: null, category: 'Aktywo (kwota)' })
    const snap = (name: string) => ({ account: 'A|1', broker: 'A', number: '1', asOf: '2026-12-10T23:59:59', manual: true, positions: [pos(name)] })
    await db.snapshots.put(snap('Lokata lokalna') as any)
    await trialRestore(v2({ snapshots: [snap('Lokata z kopii')] }))
    expect(symLabel('@AAA111')).toBe('Lokata lokalna')
  })

  it('sprzątanie: stara pozostałość po przerwanej próbie znika, świeża (możliwa próba w innej karcie) zostaje', async () => {
    const now = Date.now()
    const old = `${TRIAL_PREFIX}${now - 11 * 60_000}-abc`, fresh = `${TRIAL_PREFIX}${now - 60_000}-def`
    for (const n of [old, fresh]) { const d = new Dexie(n); d.version(1).stores({ x: 'k' }); await d.open(); d.close() }
    expect(await cleanupTrials(now)).toBe(1)
    expect(await trials()).toEqual([fresh])
    // kolejna próba po czasie usuwa i tę
    expect(await cleanupTrials(now + 10 * 60_000)).toBe(1)
    expect(await trials()).toEqual([])
  })
})

describe('#20: osierocone korekty w kontroli kopii', () => {
  it('korekta bez wpisu w kopii jest wymieniona; korekta z wpisem i pusta korekta – nie', () => {
    const c = checkBackup(v2({ settings: { txEdits: { 'csv:1': { amount: 150 }, 'csv:brak': { amount: 5 }, 'csv:brak2': { note: 'x' }, 'csv:pusta': null } } }))
    expect(c.orphanEdits).toEqual(['csv:brak', 'csv:brak2'])
    expect(checkBackup(v2()).orphanEdits).toEqual([])
  })

  it('osierocona korekta nie blokuje odtworzenia i zostaje w ustawieniach', async () => {
    await restoreBackup(v2({ settings: { txEdits: { 'csv:brak': { amount: 5 } } } }))
    expect(await getMeta('txEdits', null)).toEqual({ 'csv:brak': { amount: 5 } })
  })
})
