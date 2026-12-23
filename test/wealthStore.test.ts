/**
 * Majątek netto M1: tabela `wealth` w bazie i w kopii zapasowej oraz warunek „zero regresji” –
 * wpisy oszczędności nie zmieniają wyniku inwestycji, XIRR ani PIT-38. Dane zmyślone.
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, describe, expect, it } from 'vitest'
import { PortfelDB, backupCurrent, db, exportAll, getBackupStatus, getMeta, importAll, markBackup } from '../src/db'
import { checkBackup } from '../src/core/backup'
import { buildModel } from '../src/model'
import { performance } from '../src/core/performance'
import { trialRestore } from '../src/restore'
import { addLoan, addSaving, changeLoan, deleteWealth, removeBalance, setBalance, updateSaving } from '../src/wealth'
import { loanState } from '../src/core/loans'

const A = 'T|1'
const base = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }
async function seedPortfolio() {
  await db.accounts.put({ key: A, broker: 'T', number: '1', label: 'Testowy', wrapper: 'Zwykły' } as any)
  await db.tx.bulkAdd([
    { ...base, date: '2026-01-05T10:00:00.000Z', type: 'DEPOSIT', amount: 10_000 },
    { ...base, date: '2026-01-10T10:00:00.000Z', type: 'BUY', symbol: 'ABC', quantity: 100, price: 50, fee: 5 },
    { ...base, date: '2026-06-10T10:00:00.000Z', type: 'SELL', symbol: 'ABC', quantity: 40, price: 70, fee: 5 },
    { ...base, date: '2026-07-01T10:00:00.000Z', type: 'DIVIDEND', symbol: 'ABC', amount: 81, tax: 19 },
  ] as any)
  await db.prices.put({ symbol: 'ABC', price: 65, currency: 'PLN', asOf: '2026-12-18', source: 'ręczna' } as any)
}
const konto = () => addSaving({ name: 'Konto', bank: 'Bank', type: 'konto oszczędnościowe', currency: 'PLN', rate: 5, balance: { date: '2026-12-01', amount: 25_000 } })
const file = async () => JSON.parse(JSON.stringify(await exportAll()))

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('zapis oszczędności', () => {
  it('dodanie, nowe saldo, zmiana opisu, usunięcie salda i wpisu', async () => {
    const s = await konto()
    await setBalance(s.id, { date: '2026-12-19', amount: 26_000 })
    await setBalance(s.id, { date: '2026-12-19', amount: 26_500 }) // ten sam dzień: zastąpienie
    await updateSaving(s.id, { name: ' Poduszka ', type: 'lokata', until: '2027-03-31', bank: '' })
    expect(await db.wealth.get(s.id)).toEqual({ id: s.id, kind: 'saving', type: 'lokata', name: 'Poduszka', currency: 'PLN', rate: 5, until: '2027-03-31',
      balances: [{ date: '2026-12-01', amount: 25_000 }, { date: '2026-12-19', amount: 26_500 }] })
    await updateSaving(s.id, { type: 'konto osobiste' })
    expect(((await db.wealth.get(s.id)) as any).until).toBeUndefined() // termin dotyczy tylko lokaty
    await removeBalance(s.id, '2026-12-19')
    await expect(removeBalance(s.id, '2026-12-01')).rejects.toThrow(/jedyne saldo/)
    await deleteWealth(s.id)
    expect(await db.wealth.count()).toBe(0)
  })
  it('błędny wpis nie trafia do bazy', async () => {
    await expect(addSaving({ name: '', type: 'lokata', currency: 'PLN', balance: { date: '2026-12-01', amount: 1 } })).rejects.toThrow(/brak nazwy/)
    await expect(addSaving({ name: 'x', type: 'lokata', currency: 'PLN', balance: { date: '2026-12-01', amount: -5 } })).rejects.toThrow(/saldo nr 1/)
    const s = await konto()
    await expect(setBalance(s.id, { date: 'wczoraj', amount: 1 })).rejects.toThrow()
    expect(await db.wealth.toArray()).toEqual([s])
  })
})

const kredyt = () => addLoan({ name: ' Kredyt ', type: 'hipoteczny', currency: 'PLN', principal: 100_000, start: '2025-01-10', months: 60, rates: [{ from: '2025-01-10', rate: 6 }], installments: 'równe' })
describe('zapis zobowiązań', () => {
  it('dodanie, zmiana stopy, nadpłata, saldo z banku; błędna zmiana niczego nie zapisuje', async () => {
    const l = await kredyt()
    expect(l).toMatchObject({ kind: 'loan', name: 'Kredyt', overpayments: [], balances: [] })
    await changeLoan(l.id, c => ({ ...c, rates: [...c.rates, { from: '2026-01-10', rate: 7 }], overpayments: [{ date: '2025-07-10', amount: 20_000, effect: 'okres' }] }))
    await changeLoan(l.id, c => ({ ...c, balances: [{ date: '2026-06-15', amount: 50_000 }] }))
    const saved = (await db.wealth.get(l.id)) as any
    expect(saved.rates).toHaveLength(2)
    expect(loanState(saved, '2026-06-20').balance).toBe(50_000)
    await expect(changeLoan(l.id, c => ({ ...c, rates: [] }))).rejects.toThrow(/harmonogram wymaga oprocentowania/)
    await expect(changeLoan(l.id, c => ({ ...c, overpayments: [{ date: '2025-07-10', amount: -1, effect: 'okres' }] }))).rejects.toThrow(/nadpłata nr 1/)
    expect(await db.wealth.get(l.id)).toEqual(saved)
    // funkcje oszczędności nie ruszają kredytu
    await expect(setBalance(l.id, { date: '2026-06-15', amount: 1 })).rejects.toThrow(/nie istnieje/)
    const f = JSON.parse(JSON.stringify(await exportAll()))
    await db.wealth.clear(); await importAll(f)
    expect(await db.wealth.get(l.id)).toEqual(saved)
  })
})

describe('zero regresji: silnik nie widzi tabeli wealth', () => {
  it('wynik, XIRR i PIT-38 są identyczne przed i po dodaniu oszczędności', async () => {
    await seedPortfolio()
    const snapshot = async () => {
      const m = await buildModel()
      const p = performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-19T12:00:00Z', m.reports, m.capital, m.capitalConfirmed)
      return JSON.parse(JSON.stringify({ pit: m.engine.pit38(2026), endValue: p.endValue, result: p.result, resultPct: p.resultPct, xirr: p.xirr, paidIn: p.paidIn, cash: p.cash,
        holdings: m.holdings.map(h => [h.symbol, h.quantity, h.value]) }))
    }
    const before = await snapshot()
    expect(before.pit.taxTotal).toBeGreaterThan(0)
    expect(before.xirr).not.toBeNull()
    await konto(); await kredyt()
    await addSaving({ name: 'Euro', type: 'konto osobiste', currency: 'EUR', balance: { date: '2026-12-10', amount: 1_000 } })
    await addSaving({ name: 'Lokata', type: 'lokata', currency: 'PLN', until: '2027-03-31', rate: 6, balance: { date: '2026-10-01', amount: 40_000 } })
    expect(await snapshot()).toEqual(before)
  })
})

describe('kopia zapasowa obejmuje wealth', () => {
  it('eksport i przywrócenie odtwarzają wpisy; pusta lista w pliku czyści sekcję', async () => {
    await seedPortfolio(); const s = await konto()
    const f = await file()
    expect(f.version).toBe(2)
    expect(f.wealth).toEqual([s])
    expect(checkBackup(f).counts.wealth).toBe(1)
    await db.wealth.clear(); await importAll(f)
    expect(await db.wealth.toArray()).toEqual([s])
    expect(await backupCurrent()).toBe(true)
    await importAll({ ...f, wealth: [] })
    expect(await db.wealth.count()).toBe(0)
  })
  it('starsza kopia bez sekcji wealth niczego w oszczędnościach nie zmienia – także przy wyborze „usuń brakujące sekcje”', async () => {
    await seedPortfolio()
    const old = await file(); delete old.wealth
    expect(checkBackup(old).missing).toEqual(['wealth'])
    const s = await konto()
    await markBackup()
    await importAll(old, { missing: 'clear' })
    expect(await db.wealth.toArray()).toEqual([s])
    // urządzenie ma teraz więcej niż plik: potwierdzenie kopii znika do czasu nowej, pełnej kopii
    expect(await getMeta('lastBackup', null)).toBeNull()
    expect(await backupCurrent()).toBe(false)
  })
  it('starsza kopia bez sekcji wealth na urządzeniu bez oszczędności: kopia pozostaje potwierdzona', async () => {
    await seedPortfolio()
    const old = await file(); delete old.wealth
    await importAll(old)
    expect(await backupCurrent()).toBe(true)
  })
  it('próbne odtworzenie starszej kopii przenosi oszczędności z urządzenia do danych próbnych', async () => {
    await seedPortfolio()
    const old = await file(); delete old.wealth
    await konto()
    const t = await trialRestore(old)
    expect(t.check.missing).toEqual(['wealth'])
    expect(t.tx).toBe(4)
    expect(await db.wealth.count()).toBe(1)
  })
  it('uszkodzony wpis albo powtórzony identyfikator w sekcji wealth zatrzymuje przywracanie przed zapisem', async () => {
    await seedPortfolio(); const s = await konto()
    const f = await file()
    expect(() => checkBackup({ ...f, wealth: [{ ...s, balances: [{ date: 'x', amount: 1 }] }] })).toThrow(/majątek nr 1: saldo nr 1/)
    expect(() => checkBackup({ ...f, wealth: [s, s] })).toThrow(/ten sam klucz/)
    expect(() => checkBackup({ ...f, wealth: [{ ...s, kind: 'jacht' }] })).toThrow(/nieznany rodzaj wpisu/)
    await expect(importAll({ ...f, wealth: [{ ...s, name: '' }] })).rejects.toThrow(/brak nazwy/)
    expect(await db.wealth.toArray()).toEqual([s])
  })
})

describe('aktualność kopii', () => {
  it('dodanie, zmiana salda i usunięcie oszczędności unieważnia kopię; bez oszczędności odcisk danych jest taki jak przed tą zmianą', async () => {
    await seedPortfolio()
    const mark = await markBackup()
    const s = await konto()
    expect(await backupCurrent()).toBe(false)
    await markBackup(); expect(await backupCurrent()).toBe(true)
    await setBalance(s.id, { date: '2026-12-19', amount: 1 })
    expect(await backupCurrent()).toBe(false)
    await deleteWealth(s.id)
    // znacznik sprzed pierwszego wpisu znów opisuje dane: pusta tabela nie zmienia skrótu
    expect((await markBackup()).digest).toBe(mark.digest)
  })
  it('same oszczędności (bez rachunków) to dane do zabezpieczenia: przypomnienie o pierwszej kopii', async () => {
    expect((await getBackupStatus()).hasData).toBe(false)
    await konto()
    expect(await getBackupStatus()).toMatchObject({ hasData: true, never: true, remind: true })
    await markBackup()
    expect(await getBackupStatus()).toMatchObject({ hasData: true, never: false, changed: false, remind: false })
  })
})

describe('migracja bazy', () => {
  it('baza w wersji 2 z danymi dostaje pustą tabelę wealth, dane zostają', async () => {
    const name = 'portfel-migracja-' + Date.now()
    const v2 = new Dexie(name)
    v2.version(1).stores({ tx: '++id, account, date, type, symbol, source, &extId', accounts: 'key', raw: 'key, account, kind', snapshots: 'account', prices: 'symbol', losses: 'year', meta: 'key' })
    v2.version(2).stores({ issues: '++id, &key, status, account', valuations: '[account+date], account' })
    await v2.table('accounts').put({ key: A, label: 'Testowy', wrapper: 'Zwykły' })
    await v2.table('meta').put({ key: 'pitRate', value: 0.32 })
    v2.close()
    const now = new PortfelDB(name)
    expect(await now.accounts.count()).toBe(1)
    expect((await now.meta.get('pitRate'))!.value).toBe(0.32)
    expect(await now.wealth.count()).toBe(0)
    expect(now.verno).toBe(3)
    now.close(); await Dexie.delete(name)
  })
})
