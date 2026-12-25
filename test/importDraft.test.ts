/**
 * Etap 3 przebudowy importu: jedna droga zapisu dla każdego domu.
 * – błąd w środku zapisu nie zostawia niczego (każdy plik każdego domu),
 * – ten sam plik zapisywany równocześnie w dwóch kartach nie dubluje operacji,
 * – decyzja z karty jest sprawdzana ponownie w transakcji zapisu,
 * – nowy dom to katalog z modułem i wpisy na listach; przejście z własnego mapowania (CSV) na moduł pyta o zbieżne operacje.
 * Dane fikcyjne.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importSet } from './fixtures/importSet'
import { zmyslony } from './fixtures/brokers/zmyslony'
import { zmyslonyInfo } from './fixtures/brokers/zmyslony/info'

// @ts-ignore – zmienna środowiskowa Node
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const imp = await import('../src/importer')
const { BROKERS } = await import('../src/brokers')
const { BROKER_INFOS } = await import('../src/brokers/info')
const { importFile, ImportNeedsAccount, ImportNeedsOverlap, ImportNeedsDecision } = imp
type Options = NonNullable<Parameters<typeof importFile>[1]>

const TABLES = ['tx', 'raw', 'accounts', 'snapshots', 'prices', 'issues', 'valuations', 'meta'] as const
const dump = async () => JSON.stringify(Object.fromEntries(await Promise.all(TABLES.map(async t => [t, await (db as any)[t].toArray()]))))
const text = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(body).buffer }) as unknown as File
/** Import ze stałymi odpowiedziami na pytania: rachunek z pliku (albo `to`), zbieżne operacje pominięte. */
async function answered(file: File, to?: string, opt: Options = {}): Promise<string> {
  for (let i = 0; i < 4; i++) {
    try { return await importFile(file, opt) }
    catch (e: any) {
      if (e instanceof ImportNeedsAccount) opt = { ...opt, accounts: Object.fromEntries(e.unknown.map(u => [u.key, to ?? u.key])), seen: e.seen, existed: e.existed }
      else if (e instanceof ImportNeedsOverlap) opt = { ...e.answers, overlap: { print: e.print, distinct: [] } }
      else if (e instanceof ImportNeedsDecision) opt = { ...opt, force: e.consent, layout: e.layout, remember: e.remember }
      else throw e
    }
  }
  throw new Error('za dużo pytań')
}

beforeEach(async () => { await Promise.all(TABLES.map(t => (db as any)[t].clear())) })
afterEach(() => vi.restoreAllMocks())

describe('wspólny zapis: wszystko albo nic, dla każdego domu', () => {
  for (const f of importSet()) {
    it(`${f.name}: błąd po zapisaniu operacji niczego nie zostawia; po ustaniu awarii import przechodzi`, async () => {
      const before = await dump()
      const add = db.tx.bulkAdd.bind(db.tx)
      const spy = vi.spyOn(db.tx, 'bulkAdd').mockImplementationOnce((async (rows: any) => { await add(rows); throw new Error('awaria zapisu') }) as any)
      await expect(answered(f)).rejects.toThrow(/awaria zapisu/)
      expect(spy).toHaveBeenCalled()
      expect(await dump()).toBe(before)
      expect(await answered(f)).toEqual(expect.any(String))
      expect(await db.accounts.count()).toBe(1)
    })
    it(`${f.name}: błąd na ostatnim kroku (rejestr spraw, odczyt stanu po zapisie) niczego nie zostawia`, async () => {
      const before = await dump()
      // ostatnie odczyty w transakcji: stan po zapisie, a potem rejestr spraw
      const get = db.snapshots.get.bind(db.snapshots)
      let calls = 0
      const total = await (async () => { const s = vi.spyOn(db.snapshots, 'get').mockImplementation(((k: any) => { calls++; return get(k) }) as any); await answered(f); s.mockRestore(); return calls })()
      await Promise.all(TABLES.map(t => (db as any)[t].clear()))
      calls = 0
      vi.spyOn(db.snapshots, 'get').mockImplementation(((k: any) => { if (++calls === total) throw new Error('awaria zapisu'); return get(k) }) as any)
      await expect(answered(f)).rejects.toThrow(/awaria zapisu/)
      expect(await dump()).toBe(before)
    })
    it(`${f.name}: dwie karty zapisują ten sam plik równocześnie – wynik jak po jednym imporcie`, async () => {
      await answered(f)
      const once = { tx: await db.tx.count(), accounts: await db.accounts.count(), snapshots: await db.snapshots.count(), valuations: await db.valuations.count() }
      await Promise.all(TABLES.map(t => (db as any)[t].clear()))
      // obie karty dostają to samo pytanie i tę samą odpowiedź, zanim którakolwiek zapisze
      const asked: any = await importFile(f).catch(e => e)
      const opt: Options = asked instanceof ImportNeedsAccount ? { accounts: Object.fromEntries(asked.unknown.map((u: any) => [u.key, u.key])), seen: asked.seen, existed: asked.existed } : {}
      const out = await Promise.allSettled([importFile(f, opt), importFile(f, opt)])
      // druga karta albo rozpoznaje operacje pierwszej, albo zostaje zatrzymana – nigdy nie dopisuje ich drugi raz
      expect(out.some(r => r.status === 'fulfilled')).toBe(true)
      expect({ tx: await db.tx.count(), accounts: await db.accounts.count(), snapshots: await db.snapshots.count(), valuations: await db.valuations.count() }).toEqual(once)
    })
  }
})

describe('decyzja z karty jest sprawdzana ponownie przy zapisie', () => {
  const orders = () => importSet().find(f => f.name === 'Raport_historia_zlecen.csv')!
  const pko = (n: string) => db.accounts.put({ key: `PKO|${n}`, broker: 'PKO', number: n, label: `PKO …${n}`, wrapper: 'Zwykły' } as any)
  it('plik bez numeru rachunku: druga karta zapisała te same zlecenia gdzie indziej – zapis zatrzymany, nic nie dopisano', async () => {
    await pko('111'); await pko('222')
    const q: any = await importFile(orders()).catch(e => e)
    expect(q).toBeInstanceOf(ImportNeedsAccount)
    const key = q.unknown[0].key
    // druga karta: ten sam plik na inny rachunek, już po ustaleniu rachunku w pierwszej (odczyt przed transakcją)
    const { commit, recognize } = await import('../src/brokers')
    const body = new TextDecoder().decode(await orders().arrayBuffer()).replace(/^\uFEFF/, '')
    const draft = recognize({ kind: 'text', text: body })!.read({ file: orders() })
    const realOwners = db.accounts.toArray.bind(db.accounts)
    let raced = false
    vi.spyOn(db.accounts, 'toArray').mockImplementation((async () => { const rows = await realOwners(); if (!raced) { raced = true; await importFile(orders(), { accounts: { [key]: 'PKO|222' } }) } return rows }) as any)
    const before = async () => (await db.tx.toArray()).map(t => t.account)
    await expect(commit(draft, { file: orders(), accounts: { [key]: 'PKO|111' } })).rejects.toThrow(/w międzyczasie zapisane na innym rachunku/)
    expect(new Set(await before())).toEqual(new Set(['PKO|222']))
    expect(await db.tx.count()).toBe(2)
  })
  it('plik bez numeru rachunku w paczce jest czytany po pozostałych', async () => {
    const files = importSet()
    const first = [orders(), ...files.filter(f => f.name !== 'Raport_historia_zlecen.csv')]
    expect((await imp.importOrder(first)).map(f => f.name).at(-1)).toBe('Raport_historia_zlecen.csv')
    expect((await imp.importOrder(first)).slice(0, -1).map(f => f.name)).toEqual(first.slice(1).map(f => f.name))
  })
})

describe('nowy dom: katalog z modułem i wpisy na listach', () => {
  const FILE = ['DOM ZMYSLONY;777', 'a1;2025-03-10;BUY;PZU;100;61.2;', 'a2;2025-11-05;SELL;PZU;40;66.1;', 'a3;2025-06-20;DIVIDEND;PZU;;;12.4', ''].join('\n')
  /** Te same operacje wczytane wcześniej z pliku według własnego mapowania (wynik mapowania = szablon CSV aplikacji). */
  const MAPPED = ['data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka',
    '2025-03-10 10:15;Zmyślony;777;BUY;PZU;100;61,20;PLN;;;;;', '2025-11-05;Zmyślony;777;SELL;PZU;40;66,10;PLN;;;;;', '2025-06-20;Zmyślony;777;DIVIDEND;PZU;;;PLN;;12,40;;;', ''].join('\n')
  beforeEach(() => { BROKERS.splice(BROKERS.length - 1, 0, zmyslony); BROKER_INFOS.push(zmyslonyInfo) }) // wpisy na listach: przed własnym CSV, który bierze każdy plik tekstowy
  afterEach(() => { BROKERS.splice(BROKERS.indexOf(zmyslony), 1); BROKER_INFOS.splice(BROKER_INFOS.indexOf(zmyslonyInfo), 1) })

  it('plik nowego domu jest rozpoznawany, zapisywany raz i nie dubluje się przy ponownym imporcie', async () => {
    expect((await imp.describeFile(text('zm.csv', FILE))).label).toBe('Zmyślony – historia operacji')
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 3 nowych operacji (z 3)')
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 0 nowych operacji (z 3)')
    expect((await db.accounts.toArray()).map(a => [a.key, a.label])).toEqual([['Zmyślony|777', 'Zmyślony …777']])
    expect((await db.tx.toArray()).map(t => [t.account, t.extId, t.file])).toEqual([['Zmyślony|777', 'zm:777:a1', 'zm.csv'], ['Zmyślony|777', 'zm:777:a2', 'zm.csv'], ['Zmyślony|777', 'zm:777:a3', 'zm.csv']])
  })
  it('#71/#72 działają dla nowego domu: rachunek dodany ręcznie – pytanie o cel, dopisanie z pochodzeniem i zapamiętanym przypisaniem', async () => {
    await db.accounts.put({ key: 'Ręczny|1', broker: 'Ręczny', number: '1', label: 'Mój rachunek', wrapper: 'Zwykły', manual: true } as any)
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    expect(q).toBeInstanceOf(ImportNeedsAccount)
    expect(await db.tx.count()).toBe(0)
    expect(await importFile(text('zm.csv', FILE), { accounts: { 'Zmyślony|777': 'Ręczny|1' }, seen: q.seen, existed: q.existed })).toBe('Zmyślony: 3 nowych operacji (z 3) – dopisano do: Mój rachunek')
    expect((await db.tx.toArray()).every(t => t.account === 'Ręczny|1' && t.origin === 'Zmyślony|777' && !!t.linked)).toBe(true)
    expect((await db.meta.get('accountAliases'))?.value).toEqual({ 'Zmyślony|777': 'Ręczny|1' })
    // ponowny import trafia w to samo miejsce bez pytania
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 0 nowych operacji (z 3) – dopisano do: Mój rachunek')
  })
  it('#73 działa dla nowego domu: rachunek w archiwum nie przyjmuje operacji', async () => {
    await importFile(text('zm.csv', FILE))
    await db.accounts.update('Zmyślony|777', { archived: '2026-01-01' } as any)
    await expect(importFile(text('zm2.csv', FILE.replace('a1;', 'a9;')))).rejects.toThrow(/w archiwum/)
    expect(await db.tx.count()).toBe(3)
  })
  it('przejście z mapowania na moduł: zbieżne operacje – pytanie przed zapisem, domyślnie pominięte, decyzja zapamiętana', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const before = await dump()
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    expect(q).toBeInstanceOf(ImportNeedsOverlap)
    expect(q.rows.map((r: any) => [r.row, r.id])).toEqual([[2, 'zm:777:a1'], [3, 'zm:777:a2'], [4, 'zm:777:a3']])
    expect(await dump()).toBe(before)
    expect(await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: [] } })).toBe('Zmyślony: 0 nowych operacji (z 3); ⚠ 3 do sprawdzenia → Transakcje › Do poprawy; 3 pominięto jako zapisane wcześniej z pliku CSV')
    expect(await db.tx.count()).toBe(3)
    // ponowny import: bez pytania, nic nie dopisuje
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 0 nowych operacji (z 3); 3 pominięto jako zapisane wcześniej z pliku CSV')
    expect(await db.tx.count()).toBe(3)
    // każdy pominięty wiersz ma w rejestrze propozycję dodania jako osobnej operacji
    expect((await db.issues.toArray()).map(i => [i.level, i.status, i.proposal?.label])).toEqual(Array(3).fill(['warning', 'open', 'Dodaj jako osobną transakcję']))
  })
  it('pominięcie obowiązuje tylko, dopóki zbieżna operacja z CSV istnieje: po jej usunięciu ponowny import dopisuje wiersze', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: [] } })
    expect(await db.tx.count()).toBe(3)
    // operacje z CSV znikają (usunięte ręcznie albo cofnięty import): historia nie może zniknąć po cichu
    await db.tx.clear()
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 3 nowych operacji (z 3)')
    expect((await db.tx.toArray()).map(t => t.extId)).toEqual(['zm:777:a1', 'zm:777:a2', 'zm:777:a3'])
    expect(((await db.meta.get('importChoices'))?.value as any).passed).toEqual([])
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 0 nowych operacji (z 3)')
  })
  it('usunięta jedna z operacji CSV: jej wiersz wraca jako nowy, pozostałe pominięcia obowiązują dalej', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: [] } })
    await db.tx.delete((await db.tx.toArray()).find(t => t.type === 'DIVIDEND')!.id!)
    expect(await importFile(text('zm.csv', FILE))).toBe('Zmyślony: 1 nowych operacji (z 3); 2 pominięto jako zapisane wcześniej z pliku CSV')
    expect((await db.tx.toArray()).filter(t => t.type === 'DIVIDEND').map(t => t.extId)).toEqual(['zm:777:a3'])
  })
  it('wiersz pominięty wcześniej najpierw zajmuje swój wpis z CSV: nowy identyczny wiersz nie jest z nim mylony', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: [] } })
    // nowy plik: nowy wiersz a0 o tej samej treści co a3 stoi PRZED a3; jedyny wpis z CSV należy do pominiętego wcześniej a3
    const more = FILE.replace('a3;2025-06-20;DIVIDEND;PZU;;;12.4', 'a0;2025-06-20;DIVIDEND;PZU;;;12.4\na3;2025-06-20;DIVIDEND;PZU;;;12.4')
    expect(await importFile(text('zm2.csv', more))).toBe('Zmyślony: 1 nowych operacji (z 4); 3 pominięto jako zapisane wcześniej z pliku CSV')
    expect((await db.tx.toArray()).filter(t => t.type === 'DIVIDEND').map(t => t.extId).sort()).toEqual([expect.stringMatching(/^csv2:/), 'zm:777:a0'])
  })
  it('wiersz zaznaczony jako odrębna operacja zostaje dopisany; reszta pominięta', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    expect(await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: ['zm:777:a3'] } })).toContain('Zmyślony: 1 nowych operacji (z 3)')
    expect((await db.tx.toArray()).map(t => t.extId).filter(x => x!.startsWith('zm:'))).toEqual(['zm:777:a3'])
    expect(await importFile(text('zm.csv', FILE))).toContain('0 nowych operacji')
    expect(await db.tx.count()).toBe(4)
  })
  it('dopasowanie 1:1: dwa identyczne wiersze modułu i jedna operacja z CSV – pytanie o jeden, drugi dopisany', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const twice = FILE.replace('a2;', 'a2;').replace('a3;2025-06-20;DIVIDEND;PZU;;;12.4', 'a3;2025-06-20;DIVIDEND;PZU;;;12.4\na4;2025-06-20;DIVIDEND;PZU;;;12.4')
    const q: any = await importFile(text('zm.csv', twice)).catch(e => e)
    expect(q.rows.map((r: any) => r.id)).toEqual(['zm:777:a1', 'zm:777:a2', 'zm:777:a3'])
    expect(await importFile(text('zm.csv', twice), { overlap: { print: q.print, distinct: [] } })).toContain('Zmyślony: 1 nowych operacji (z 4)')
    expect((await db.tx.toArray()).filter(t => t.type === 'DIVIDEND')).toHaveLength(2)
  })
  it('dwie karty: dane zmieniły się od pytania – odpowiedź nieważna, pytanie wraca z aktualną listą, nic nie zapisano', async () => {
    await importFile(text('eksport.csv', MAPPED))
    const q: any = await importFile(text('zm.csv', FILE)).catch(e => e)
    const gone = (await db.tx.toArray()).find(t => t.type === 'DIVIDEND')!
    await db.tx.delete(gone.id!) // druga karta usuwa operację z CSV
    const before = await dump()
    const again: any = await importFile(text('zm.csv', FILE), { overlap: { print: q.print, distinct: [] } }).catch(e => e)
    expect(again).toBeInstanceOf(ImportNeedsOverlap)
    expect(again.rows.map((r: any) => r.id)).toEqual(['zm:777:a1', 'zm:777:a2'])
    expect(await dump()).toBe(before)
    expect(await importFile(text('zm.csv', FILE), { overlap: { print: again.print, distinct: [] } })).toContain('Zmyślony: 1 nowych operacji (z 3)')
  })
  it('zwykły ponowny import dzisiejszych plików nie pyta o zbieżne operacje', async () => {
    for (const round of [1, 2]) for (const f of importSet()) expect(await answered(f), `${f.name}, przebieg ${round}`).not.toContain('pominięto jako zapisane wcześniej z pliku CSV')
    expect((await db.meta.get('importChoices'))?.value).toBeUndefined()
  })
  it('błąd w środku zapisu pliku nowego domu niczego nie zostawia', async () => {
    const before = await dump()
    const add = db.tx.bulkAdd.bind(db.tx)
    vi.spyOn(db.tx, 'bulkAdd').mockImplementationOnce((async (rows: any) => { await add(rows); throw new Error('awaria zapisu') }) as any)
    await expect(importFile(text('zm.csv', FILE))).rejects.toThrow(/awaria zapisu/)
    expect(await dump()).toBe(before)
  })
})
