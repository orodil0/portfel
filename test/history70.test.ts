/** Audyt #70: jedno przeliczenie = jeden odczyt historii; uzgodnienie sortuje raz i grupuje po rachunku – wyniki bez zmian. */
import 'fake-indexeddb/auto'
import { liveQuery } from 'dexie'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, setMeta } from '../src/db'
import { buildModel, modelInputs, reconcile, type Model } from '../src/model'
import { performance } from '../src/core/performance'
import { qtyAfter, txOrder } from '../src/core/lots'
import { reportCut } from '../src/core/bookDay'
import type { Snapshot, Tx } from '../src/core/types'

const TABLES = ['tx', 'accounts', 'prices', 'losses', 'snapshots'] as const
const clear = () => Promise.all([...TABLES.map(t => db[t].clear()), db.meta.clear()])
beforeEach(async () => { await clear() })
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms))

/** Fikcyjna historia: `n` operacji w zł na `accounts` rachunkach; kupna, sprzedaże, dywidendy, wpłaty, podziały tego samego dnia co transakcje. */
async function seed(n: number, accounts: number) {
  let s = 12345
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
  const keys = Array.from({ length: accounts }, (_, i) => `D|${i}`)
  await db.accounts.bulkPut(keys.map((key, i) => ({ key, broker: 'D', number: String(i), label: `Rachunek ${i}`, wrapper: i % 7 === 0 ? 'IKE' : 'Zwykły' })) as any)
  const tx: Tx[] = [], held = new Map<string, number>()
  const start = Date.UTC(2021, 0, 4, 9)
  for (let i = 0; i < n; i++) {
    const account = keys[i % accounts], symbol = `S${Math.floor(rnd() * 12)}.PL`, k = account + '§' + symbol
    // kilka operacji w tej samej sekundzie: o kolejności decyduje typ i identyfikator
    const date = new Date(start + Math.floor(i / 6) * 3_600_000 * 4).toISOString()
    const have = held.get(k) ?? 0, r = rnd()
    const base = { account, date, currency: 'PLN', fee: 0, amount: 0, quantity: 0, price: 0, source: 'manual' as const }
    if (i < accounts) tx.push({ ...base, type: 'DEPOSIT', amount: 1_000_000 })
    else if (r < 0.03 && have > 0) { tx.push({ ...base, type: 'SPLIT', symbol, quantity: 2 }); held.set(k, have * 2) }
    else if (r < 0.35 && have >= 1) { const q = Math.max(1, Math.floor(have * rnd())); tx.push({ ...base, type: 'SELL', symbol, quantity: q, price: 10 + Math.floor(rnd() * 90), fee: 1 }); held.set(k, have - q) }
    else if (r < 0.45 && have > 0) tx.push({ ...base, type: 'DIVIDEND', symbol, amount: Math.round(have * rnd() * 100) / 100 })
    else { const q = 1 + Math.floor(rnd() * 20); tx.push({ ...base, type: 'BUY', symbol, quantity: q, price: 10 + Math.floor(rnd() * 90), fee: 1 }); held.set(k, have + q) }
  }
  await db.tx.bulkAdd(tx)
  await db.prices.bulkPut(Array.from({ length: 12 }, (_, i) => ({ symbol: `S${i}.PL`, price: 50 + i, currency: 'PLN', asOf: '2026-12-18T16:00:00Z', source: 'ręcznie' })) as any)
  // raport w połowie historii dla każdego rachunku (uzgodnienie)
  const mid = tx[Math.floor(n / 2)].date
  const snaps: Snapshot[] = keys.map((account, i) => ({ account, broker: 'D', number: String(i), asOf: mid, cash: 1000 + i,
    positions: [0, 1, 2].map(j => ({ symbol: `S${j}.PL`, name: `S${j}`, quantity: 5 + j, price: 50, currency: 'PLN', value: 250, valueCurrency: 'PLN', cost: null })) }))
  await db.snapshots.bulkPut(snaps)
  return { keys, mid }
}
/** Wszystko, co z modelu widzi użytkownik: pozycje, partie, podatek, wynik, uzgodnienie, kolejność operacji. */
function print(m: Model, today: string) {
  const years = [2021, 2022, 2023, 2024, 2025, 2026]
  return JSON.stringify({
    order: m.tx.map(t => t.id), trades: m.engine.trades().map(t => t.id),
    holdings: m.engine.holdings(today), all: m.holdings.map(h => [h.account, h.symbol, h.quantity, h.cost]),
    tax: years.map(y => [m.engine.byBroker(y), m.engine.dividends(y), m.engine.fees(y), m.engine.pit38(y).lossDeduction]),
    hypo: years.map(y => m.hypo.byBroker(y)),
    perf: performance(m.engine, m.tx, m.holdings, m.fx, () => true, today, m.reports, m.capital, m.capitalConfirmed),
    recon: reconcile(m),
  })
}
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h }
function countReads() {
  const spies = [...TABLES.map(t => vi.spyOn(db[t], 'toArray')), vi.spyOn(db.meta, 'get')]
  return { tables: () => spies.slice(0, 5).reduce((a, s) => a + s.mock.calls.length, 0), tx: () => spies[0].mock.calls.length, meta: () => spies[5].mock.calls.length, restore: () => spies.forEach(s => s.mockRestore()) }
}
/** Jedno odświeżenie widoku: odczyt obserwowanych danych i przeliczenie na tych samych danych. */
const cycle = async () => buildModel(db, await modelInputs())
/** Uzgodnienie sprzed zmiany (wzorzec): sortowanie całej historii dla każdego raportu. */
function reconLedgerOld(m: Model, s: Snapshot) {
  const qty = new Map<string, number>(); let cash = 0
  for (const t of [...m.tx].sort(txOrder)) {
    if (t.account !== s.account || t.date > reportCut(s)) continue
    if (t.type === 'BUY' || t.type === 'SELL') {
      qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + (t.type === 'BUY' ? t.quantity : -t.quantity))
      if (t.currency === 'PLN' && t.source !== 'opening') cash += t.type === 'BUY' ? -(t.quantity * t.price + t.fee) : t.quantity * t.price - t.fee
    } else if (t.type === 'SPLIT') qty.set(t.symbol!, qtyAfter(qty.get(t.symbol!) ?? 0, t))
    else if (t.currency === 'PLN') cash += t.amount
  }
  return { qty, cash: Math.round(cash * 100) / 100 }
}

describe('#70: wspólny odczyt historii i uzgodnienie bez sortowania w pętli', () => {
  for (const accounts of [1, 100]) it(`10 tys. operacji, ${accounts} rachunek/rachunków: liczba odczytów, czasy i zgodność wyników`, async () => {
    const TODAY = '2026-12-19T12:00:00.000Z'
    await seed(10_000, accounts)
    const reads = countReads()
    const t0 = globalThis.performance.now()
    const shared = await cycle()
    const t1 = globalThis.performance.now()
    const counted = { tables: reads.tables(), tx: reads.tx(), meta: reads.meta() }
    reads.restore()
    const rows = reconcile(shared)
    const t2 = globalThis.performance.now()
    // przeliczenie z własnym odczytem (próbne odtworzenie kopii) daje dokładnie to samo
    const own = await buildModel()
    const a = print(shared, TODAY), b = print(own, TODAY)
    console.log(`#70 pomiar ${accounts} rach.: odświeżenie ${(t1 - t0).toFixed(0)} ms, uzgodnienie ${(t2 - t1).toFixed(0)} ms, odczyty tabel ${counted.tables} (historia ${counted.tx}), ustawień ${counted.meta}, skrót wyniku ${hash(a)}`)
    expect(a).toBe(b)
    // uzgodnienie: te same ilości i saldo co sortowanie całej historii dla każdego raportu
    for (const s of shared.snapshots.slice(0, 5)) {
      const old = reconLedgerOld(shared, s)
      for (const r of rows.filter(x => x.account === s.account)) expect(r.ledger, `${r.account} ${r.symbol}`).toBe(r.symbol === null ? old.cash : old.qty.get(r.symbol) ?? 0)
    }
    expect(rows.length).toBeGreaterThanOrEqual(accounts * 4)
    // jedna historia na przeliczenie; ustawienia raz + pamięć kursów
    expect(counted.tx).toBe(1)
    expect(counted.tables).toBe(5)
    expect(counted.meta).toBeLessThanOrEqual(14) // #301: skład przy ręcznym koszcie; A13 i #68: doszło po jednym ustawieniu (decyzje o opłatach, odpowiedzi o ISIN, rozdział walorów), czytane raz
  }, 120_000)

  it('kolejność operacji w modelu zostaje taka jak w bazie; podział i transakcje z tej samej chwili liczone w kolejności txOrder', async () => {
    await db.accounts.put({ key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' } as any)
    const d = '2026-03-02T10:00:00.000Z', base = { account: 'D|a', currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, symbol: 'AAA.PL' }
    // w bazie: sprzedaż przed kupnem i podziałem z tej samej chwili (identyfikatory rosną w kolejności dopisywania)
    await db.tx.bulkAdd([
      { ...base, date: d, type: 'SELL', quantity: 4, price: 30 },
      { ...base, date: d, type: 'SPLIT', quantity: 2, price: 0 },
      { ...base, date: d, type: 'BUY', quantity: 3, price: 40 },
      { ...base, date: '2026-01-05T10:00:00.000Z', type: 'BUY', quantity: 5, price: 20 },
    ] as Tx[])
    await db.snapshots.put({ account: 'D|a', broker: 'D', number: 'a', asOf: '2026-06-01T00:00:00.000Z', positions: [{ symbol: 'AAA.PL', name: 'AAA', quantity: 12, price: 30, currency: 'PLN', value: 360, valueCurrency: 'PLN', cost: null }] })
    const m = await cycle(), own = await buildModel()
    const first = Math.min(...m.tx.map(t => t.id!))
    expect(m.tx.map(t => t.id! - first)).toEqual([0, 1, 2, 3])
    expect(m.engine.trades().map(t => t.id)).toEqual(own.engine.trades().map(t => t.id))
    expect(JSON.stringify(m.engine.holdings('2026-12-19T00:00:00Z'))).toBe(JSON.stringify(own.engine.holdings('2026-12-19T00:00:00Z')))
    expect(JSON.stringify(m.engine.byBroker(2026))).toBe(JSON.stringify(own.engine.byBroker(2026)))
    const r = reconcile(m).find(x => x.symbol === 'AAA.PL')!
    const old = reconLedgerOld(m, m.snapshots[0])
    expect(r.ledger).toBe(old.qty.get('AAA.PL'))
    expect(r).toMatchObject({ report: 12, diff: 12 - r.ledger })
  })

  it('korekta wpisu z importu: obserwator podaje nowe dane, przeliczenie na nich pokazuje korektę; zapis kursów nie budzi obserwatora', async () => {
    await db.accounts.put({ key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' } as any)
    await db.tx.add({ account: 'D|a', date: '2026-12-01T10:00:00.000Z', type: 'BUY', symbol: 'AAA.PL', quantity: 2, price: 10, currency: 'PLN', fee: 0, amount: 0, source: 'xtb', extId: 'x1' } as any)
    const seen: Awaited<ReturnType<typeof modelInputs>>[] = []
    const sub = liveQuery(modelInputs).subscribe({ next: v => { seen.push(v) } })
    await tick()
    expect(seen.length).toBe(1)
    expect((await buildModel(db, seen[0])).holdings[0].quantity).toBe(2)
    await setMeta('txEdits', { x1: { quantity: 7 } })
    await tick()
    expect(seen.length).toBe(2)
    const m = await buildModel(db, seen[1])
    expect(m.holdings[0].quantity).toBe(7)
    expect(m.tx[0]).toMatchObject({ quantity: 7, edited: true })
    // dane z poprzedniego odczytu nie zostały zmienione przez przeliczenie
    expect(seen[0].tx[0].quantity).toBe(2)
    expect((await buildModel(db, seen[0])).holdings[0].quantity).toBe(2)
    const n = seen.length
    await setMeta('fx', { EUR: {} }); await buildModel(db, seen[1]); await tick()
    expect(seen.length).toBe(n)
    sub.unsubscribe()
  })
})
