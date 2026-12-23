import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, describe, expect, it } from 'vitest'
import { EXT_DB, exportExtStorage, importExtStorage, moduleStorage, wipeExtStorage } from '../../src/ext/storage'

beforeEach(async () => { await wipeExtStorage() })

describe('dane modułu: osobna baza', () => {
  it('baza nie istnieje, dopóki moduł niczego nie zapisze ani nie odczyta', async () => {
    moduleStorage('a')
    expect(await Dexie.exists(EXT_DB)).toBe(false)
    expect(await exportExtStorage()).toEqual({})
    expect(await Dexie.exists(EXT_DB)).toBe(false)
  })
  it('zapis, odczyt, lista kluczy i usunięcie; moduły nie widzą nawzajem swoich danych', async () => {
    const a = moduleStorage('a'), b = moduleStorage('b')
    await a.set('plan', { akcje: 60, obligacje: 40 }); await a.set('inny', 1); await b.set('plan', 'b')
    expect(await a.get('plan')).toEqual({ akcje: 60, obligacje: 40 })
    expect(await b.get('plan')).toBe('b')
    expect(await a.keys()).toEqual(['inny', 'plan'])
    await a.delete('inny')
    expect(await a.keys()).toEqual(['plan'])
    expect(await a.get('inny')).toBeUndefined()
    expect(await Dexie.exists('portfel')).toBe(false) // baza aplikacji nie jest dotykana
  })
  it('wartość musi dać się zapisać jako JSON; klucz i identyfikator modułu niepuste', async () => {
    const a = moduleStorage('a')
    await expect(a.set('f', () => 1)).rejects.toThrow(/JSON/)
    await expect(a.set('', 1)).rejects.toThrow(/Klucz/)
    expect(() => moduleStorage('')).toThrow(/Identyfikator/)
    await a.set('d', { when: new Date('2026-01-02T00:00:00Z') })
    expect(await a.get('d')).toEqual({ when: '2026-01-02T00:00:00.000Z' })
  })
  it('sekcja kopii: eksport wszystkich modułów, import zastępuje całość, usunięcie kasuje bazę', async () => {
    await moduleStorage('a').set('x', 1); await moduleStorage('b').set('y', [2])
    const copy = await exportExtStorage()
    expect(copy).toEqual({ a: { x: 1 }, b: { y: [2] } })
    await moduleStorage('a').set('z', 3)
    await importExtStorage(copy)
    expect(await exportExtStorage()).toEqual(copy)
    await wipeExtStorage()
    expect(await Dexie.exists(EXT_DB)).toBe(false)
  })
})
