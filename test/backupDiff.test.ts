/** 05: różnice kopii i zamykanie wpisów rejestru. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { diffBackup, type DiffTx } from '../src/core/backupDiff'
import { canCloseManually, manualClose, resolvedByReimport, resolvedWholeFile, reimportClose, coverOf, closedByReimport, contentPrint, REIMPORT_FIXED } from '../src/core/issueClose'
import type { ImportIssue } from '../src/core/types'

const t = (date: string, amount: number, extra: Partial<DiffTx> = {}): DiffTx => ({ account: 'A|1', date: date + 'T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, fee: 0, amount, currency: 'PLN', source: 'manual', ...extra })
const local = [t('2026-01-02', 1000), t('2026-02-02', 500), t('2026-03-02', 0, { type: 'BUY', symbol: 'ABC', quantity: 2, price: 100, extId: 'xtb-1' })]

describe('05: diffBackup', () => {
  it('kopia identyczna: 0 dodanych, 0 usuwanych, numer wiersza w bazie nie ma znaczenia', () => {
    const d = diffBackup({ tx: local.map((x, i) => ({ ...x, id: i + 1 })) }, { tx: local.map((x, i) => ({ ...x, id: 100 + i })) })
    expect(d).toMatchObject({ added: 0, same: 3, conflicts: 0, localOnly: 0, older: false })
    expect(d.range).toEqual({ local: ['2026-01-02', '2026-03-02'], backup: ['2026-01-02', '2026-03-02'] })
  })
  it('kopia starsza: brakujące wpisy są wymienione jako usuwane, z ostrzeżeniem', () => {
    const d = diffBackup({ tx: local }, { tx: local.slice(0, 1) })
    expect(d).toMatchObject({ added: 0, same: 1, localOnly: 2, older: true })
    expect(d.samples.localOnly.map(s => s.date)).toEqual(['2026-02-02', '2026-03-02'])
    expect(d.samples.localOnly[1]).toMatchObject({ type: 'BUY', symbol: 'ABC', quantity: 2 })
  })
  it('ta sama liczba operacji, inna zawartość: dwa różne podglądy', () => {
    const a = diffBackup({ tx: local }, { tx: local })
    const b = diffBackup({ tx: local }, { tx: [local[0], local[1], t('2026-03-05', 700)] })
    expect(a.added + a.localOnly).toBe(0)
    expect(b).toMatchObject({ added: 1, localOnly: 1, same: 2 })
  })
  it('ten sam klucz, inna treść = wpis różniący się (wersja z kopii zastąpi lokalną)', () => {
    const d = diffBackup({ tx: local }, { tx: [local[0], local[1], { ...local[2], price: 110 }] })
    expect(d).toMatchObject({ conflicts: 1, added: 0, localOnly: 0, same: 2 })
    expect(d.samples.conflicts[0]).toMatchObject({ symbol: 'ABC', price: 110 })
  })
  it('duplikaty bez identyfikatora liczone jako multizbiór', () => {
    const twice = [t('2026-01-02', 1000), t('2026-01-02', 1000)]
    expect(diffBackup({ tx: twice }, { tx: twice })).toMatchObject({ same: 2, added: 0, localOnly: 0 })
    expect(diffBackup({ tx: twice }, { tx: twice.slice(0, 1) })).toMatchObject({ same: 1, localOnly: 1 })
    expect(diffBackup({ tx: twice.slice(0, 1) }, { tx: twice })).toMatchObject({ same: 1, added: 1 })
  })
  it('różnica rachunków po kluczu; kopia bez sekcji rachunków (v1) – tylko operacje', () => {
    const d = diffBackup({ tx: local, accounts: [{ key: 'A|1' }, { key: 'B|2' }] }, { tx: local, accounts: [{ key: 'A|1' }, { key: 'C|3' }] })
    expect(d.accounts).toEqual({ onlyBackup: ['C|3'], onlyLocal: ['B|2'] })
    const v1 = diffBackup({ tx: local, accounts: [{ key: 'A|1' }] }, { tx: local })
    expect(v1.accounts).toEqual({ onlyBackup: [], onlyLocal: [] })
    expect(diffBackup({ tx: local }, {})).toMatchObject({ localOnly: 3, older: true, range: { backup: null } })
  })
  it('przykładów najwyżej 5 każdego rodzaju', () => {
    const many = Array.from({ length: 20 }, (_, i) => t(`2026-04-${String(i + 1).padStart(2, '0')}`, i + 1))
    const d = diffBackup({ tx: [] }, { tx: many })
    expect(d.added).toBe(20)
    expect(d.samples.added).toHaveLength(5)
  })
  it('50 tys. operacji poniżej 500 ms', () => {
    const big = Array.from({ length: 50_000 }, (_, i) => t(`20${String(10 + (i % 17)).padStart(2, '0')}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, i, i % 3 ? { extId: 'e' + i } : {}))
    const other = big.slice(100).concat(Array.from({ length: 50 }, (_, i) => t('2027-01-01', 9e6 + i)))
    // najlepszy z trzech przebiegów: pomiar nie zależy od chwilowego obciążenia maszyny testowej
    let ms = Infinity, d = diffBackup({ tx: [] }, {})
    for (let i = 0; i < 3; i++) { const t0 = performance.now(); d = diffBackup({ tx: big }, { tx: other }); ms = Math.min(ms, performance.now() - t0) }
    console.info('diffBackup 50k:', Math.round(ms), 'ms')
    expect(d).toMatchObject({ localOnly: 100, added: 50, same: 49_900 })
    expect(ms).toBeLessThan(500)
  })
})

describe('05: zamykanie wpisów rejestru', () => {
  const issue = (over: Partial<ImportIssue> = {}): ImportIssue => ({ key: 'r:CSV:A|1:abc', file: 'plik.csv', broker: 'CSV', account: 'A|1', at: '2026-01-01T00:00:00.000Z', status: 'open', where: 'wiersz 2', raw: 'x', reason: 'brak liczby sztuk', level: 'error', history: [{ at: '2026-01-01T00:00:00.000Z', status: 'open', why: 'wykryte w plik.csv' }], ...over })
  it('ręczne zamknięcie bez powodu albo z powodem krótszym niż 3 znaki jest odrzucone', () => {
    expect(manualClose(issue(), '')).toBeNull()
    expect(manualClose(issue(), '  ab ')).toBeNull()
    const p = manualClose(issue(), '  poprawione u brokera ', '2026-02-01T00:00:00.000Z')!
    expect(p).toMatchObject({ status: 'fixed', manual: true })
    expect(p.history.at(-1)).toEqual({ at: '2026-02-01T00:00:00.000Z', status: 'fixed', why: 'poprawione poza aplikacją: poprawione u brokera' })
    expect(p.history).toHaveLength(2)
  })
  it('niezgodność z raportem nie ma ręcznego zamknięcia', () => {
    expect(canCloseManually(issue({ level: 'mismatch' }))).toBe(false)
    expect(manualClose(issue({ level: 'mismatch' }), 'sprawdzone')).toBeNull()
    expect(canCloseManually(issue({ status: 'fixed' }))).toBe(false)
  })
  it('ponowny import zamyka błąd wiersza, którego już nie zgłasza; zgłoszony ponownie i ostrzeżenia zostają otwarte', () => {
    const a = issue({ key: 'k1' }), b = issue({ key: 'k2' }), whole = issue({ key: 'k3', account: undefined, broker: '?' })
    const other = issue({ key: 'k4', account: 'B|2' }), mism = issue({ key: 'k5', level: 'mismatch' }), elsewhere = issue({ key: 'k6', file: 'inny.csv' }), ignored = issue({ key: 'k7', status: 'ignored' }), warn = issue({ key: 'k8', level: 'warning' })
    const all = [a, b, whole, other, mism, elsewhere, ignored, warn]
    const march = { from: '2026-03-01', to: '2026-03-31' }
    a.date = '2026-03-10T00:00:00.000Z'; b.date = '2026-03-11'; warn.date = '2026-03-12'
    expect(resolvedByReimport(all, 'plik.csv', new Set(['k2']), 'A|1', march).map(i => i.key)).toEqual(['k1'])
    // #230: plik o tej samej nazwie z innego okresu, plik bez dat i wiersz bez daty niczego nie zamykają
    expect(resolvedByReimport(all, 'plik.csv', new Set(), 'A|1', { from: '2026-04-01', to: '2026-04-30' })).toEqual([])
    expect(resolvedByReimport(all, 'plik.csv', new Set(), 'A|1', null)).toEqual([])
    expect(resolvedByReimport([issue({ key: 'k9' })], 'plik.csv', new Set(), 'A|1', march)).toEqual([])
    expect(coverOf(['2026-03-05T10:00:00.000Z', undefined, '2026-01-02', '2026-04-01'])).toEqual({ from: '2026-01-02', to: '2026-04-01' })
    expect(coverOf([undefined])).toBeNull()
    // #240: sprawę całego pliku zamyka tylko naprawa pliku o tej samej nazwie i tej samej zawartości; starszy wpis bez odcisku zostaje
    whole.print = '10-abc'
    expect(resolvedWholeFile(all, { file: 'plik.csv', print: '10-abc' }).map(i => i.key)).toEqual(['k3'])
    expect(resolvedWholeFile(all, { file: 'plik.csv', print: '11-xyz' })).toEqual([])
    expect(resolvedWholeFile(all, { file: 'inny.csv', print: '10-abc' })).toEqual([])
    expect(resolvedWholeFile([issue({ key: 'k10', account: undefined })], { file: 'plik.csv', print: '10-abc' })).toEqual([])
    expect(contentPrint(new TextEncoder().encode('abc'))).toBe(contentPrint(new TextEncoder().encode('abc')))
    expect(contentPrint(new TextEncoder().encode('abc'))).not.toBe(contentPrint(new TextEncoder().encode('abd')))
    expect(contentPrint(new TextEncoder().encode('abc'))).toMatch(/^3-[0-9a-z]+$/)
    const p = reimportClose(a, '2026-03-01T00:00:00.000Z')
    expect(p.status).toBe('fixed')
    expect(p.history.at(-1)!.why).toBe(REIMPORT_FIXED)
    expect((p as { manual?: boolean }).manual).toBeUndefined()
    // #230: zamknięcie przez import odróżnia się od decyzji użytkownika po ostatnim wpisie historii – także w starszych wpisach i kopiach
    expect(closedByReimport({ ...a, ...p })).toBe(true)
    expect(closedByReimport({ ...a, ...manualClose(a, 'poprawione u brokera')! })).toBe(false)
    expect(closedByReimport({ ...a, status: 'ignored', history: [...p.history, { at: '', status: 'ignored', why: 'pominięte przez Ciebie' }] })).toBe(false)
    expect(closedByReimport(a)).toBe(false)
  })
})
