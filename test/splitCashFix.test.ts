import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { splitCashId, splitCashPlan } from '../src/core/splitCashFix'
import { splitCashFields } from '../src/core/validate'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
const { db, getMeta, setMeta } = await import('../src/db')
const { applySplitCash } = await import('../src/model')

// Dane fikcyjne. #107 B: stary podział z kwotą rozdzielany na podział i osobną operację – tylko za decyzją użytkownika.
const split = (over: object = {}) => ({ account: 'A|1', date: '2026-03-01T10:00:00.000Z', type: 'SPLIT', symbol: 'ABC', name: 'ABC', quantity: 2, price: 0, fee: 3, amount: 500,
  currency: 'EUR', source: 'csv', extId: 'csv2:abc:1', note: 'z pliku', ...over }) as any

describe('plan rozdzielenia', () => {
  it('osobna operacja: typ i kwota od użytkownika, ten sam rachunek, dzień i waluta; podział bez kwot, pierwotne wartości w notatce', () => {
    const p = splitCashPlan({ ...split(), id: 7 }, { type: 'WITHDRAWAL', amount: -480 }, '2026-12-18')
    expect(p.changes).toMatchObject({ amount: 0, price: 0, fee: 0 })
    expect(p.changes.note).toContain('z pliku'); expect(p.changes.note).toContain('kwota 500,00 EUR'); expect(p.changes.note).toContain('prowizja 3,00 EUR')
    expect(p.add).toMatchObject({ account: 'A|1', date: '2026-03-01T10:00:00.000Z', type: 'WITHDRAWAL', amount: -480, currency: 'EUR', source: 'manual', extId: 'splitcash:csv2:abc:1', symbol: 'ABC' })
  })
  it('„to nie była operacja pieniężna”: samo wyzerowanie, bez nowego wpisu', () => {
    const p = splitCashPlan({ ...split(), id: 7 }, { type: null, amount: 0 }, '2026-12-18')
    expect(p.add).toBeNull(); expect(p.changes.note).toContain('bez operacji pieniężnej')
  })
  it('odrzuca: brak kwoty, typ spoza listy, wpis bez sprzeczności', () => {
    expect(() => splitCashPlan({ ...split(), id: 7 }, { type: 'DEPOSIT', amount: 0 })).toThrow('Podaj kwotę')
    expect(() => splitCashPlan({ ...split(), id: 7 }, { type: 'BUY', amount: 5 })).toThrow('rodzaj operacji')
    expect(() => splitCashPlan({ ...split({ amount: 0, fee: 0 }), id: 7 }, { type: null, amount: 0 })).toThrow('nie ma czego rozdzielać')
  })
  it('wpis bez identyfikatora importu dostaje identyfikator z numeru wpisu', () => {
    expect(splitCashId({ ...split({ extId: undefined }), id: 9 })).toBe('splitcash:id9')
  })
})

describe('zapis rozdzielenia', () => {
  beforeEach(async () => { await db.tx.clear(); await db.meta.clear() })
  it('jedno zatwierdzenie: podział wyzerowany, nowa operacja dodana, korekta nie przywraca kwoty; drugi raz się nie da', async () => {
    const id = await db.tx.add(split())
    await setMeta('txEdits', { 'csv2:abc:1': { amount: 500, note: 'moja notatka' } })
    await applySplitCash(id, { type: 'DEPOSIT', amount: 500 })
    const all = await db.tx.toArray()
    expect(all).toHaveLength(2)
    expect(splitCashFields(all.find(t => t.id === id) as any)).toEqual([])
    expect(all.find(t => t.type === 'DEPOSIT')).toMatchObject({ amount: 500, extId: 'splitcash:csv2:abc:1' })
    expect(await getMeta('txEdits', {})).toEqual({ 'csv2:abc:1': { note: 'moja notatka' } })
    await expect(applySplitCash(id, { type: 'DEPOSIT', amount: 500 })).rejects.toThrow('nie ma czego rozdzielać')
  })
  it('gdy operacja wydzielona już istnieje (np. po przywróceniu wpisu z pliku), drugi zapis jest odrzucany i nic się nie zmienia', async () => {
    const id = await db.tx.add(split())
    await db.tx.add({ ...split({ type: 'DEPOSIT', quantity: 0, fee: 0, extId: 'splitcash:csv2:abc:1', source: 'manual' }) })
    await expect(applySplitCash(id, { type: 'DEPOSIT', amount: 500 })).rejects.toThrow('już rozdzielony')
    expect((await db.tx.get(id))!.amount).toBe(500)
    expect(await db.tx.count()).toBe(2)
  })
})
