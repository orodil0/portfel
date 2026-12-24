import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import type { ExtModule } from '../../src/ext/api-v1'
import type { Model } from '../../src/model'
import { compatible, createRuntime, devModuleUrl, moduleProblem } from '../../src/ext/runtime'
import { satisfies } from '../../src/ext/semver'
import { API_VERSION } from '../../src/ext/version'

const BASE = 'https://app.example/portfel/'
const model = {} as Model
const tick = () => new Promise(r => setTimeout(r, 0))
const mod = (over: Partial<ExtModule> = {}, requires = '^1.0'): ExtModule => ({ manifest: { id: 'atrapa', name: 'Atrapa', version: '0.0.1', requires }, activate: () => ({ slots: {} }), ...over })
function rt(file: unknown, devSwitch: string | null = './m.js') {
  const load = vi.fn(async (_url: string) => file)
  const r = createRuntime({ devSwitch: () => devSwitch, base: () => BASE, load, setting: async (_k, d) => d, series: async () => null, price: async () => null, wealth: async () => ({ items: [], rates: {}, index: null }) })
  return { r, load }
}

describe('wersje interfejsu', () => {
  it('zakres ^: ta sama wersja główna, nie niższa niż wymagana', () => {
    expect(satisfies('1.0.0', '^1.0')).toBe(true)
    expect(satisfies('1.3.2', '^1.2')).toBe(true)
    expect(satisfies('1.1.0', '^1.2')).toBe(false)
    expect(satisfies('2.0.0', '^1.2')).toBe(false)
    expect(satisfies('2.0.0', '^1.2 || ^2.0')).toBe(true)
    expect(satisfies('1.0.0', '1.0.0')).toBe(true)
    expect(satisfies('1.0.1', '1.0.0')).toBe(false)
    expect(satisfies('0.3.1', '^0.3')).toBe(true)
    expect(satisfies('0.4.0', '^0.3')).toBe(false)
  })
  it('niezrozumiały zapis wymagania nie jest spełniony', () => {
    for (const bad of ['', '*', '>=1', 'latest', '^', '^1.x', '1.0.0-rc.1']) expect(satisfies('1.0.0', bad)).toBe(false)
    expect(compatible(`^${API_VERSION.split('.').slice(0, 2).join('.')}`)).toBe(true)
    expect(compatible('^99.0')).toBe(false)
  })
})

describe('przełącznik deweloperski', () => {
  it('przyjmuje tylko adres z tej samej domeny', () => {
    expect(devModuleUrl('./ext/modul.js', BASE)).toBe('https://app.example/portfel/ext/modul.js')
    expect(devModuleUrl('/ext/modul.js?x=1', BASE)).toBe('https://app.example/ext/modul.js?x=1')
    expect(devModuleUrl('https://app.example/a.js', BASE)).toBe('https://app.example/a.js')
    for (const other of ['https://evil.example/a.js', 'http://app.example/a.js', '//evil.example/a.js', 'data:text/javascript,1', 'blob:https://evil.example/1', 'javascript:alert(1)'])
      expect(devModuleUrl(other, BASE), other).toBeNull()
    expect(devModuleUrl(null, BASE)).toBeNull()
    expect(devModuleUrl('  ', BASE)).toBeNull()
  })
  it('bez przełącznika i dla obcego adresu nic nie jest ładowane', async () => {
    for (const sw of [null, '', 'https://evil.example/a.js']) {
      const { r, load } = rt({ default: mod() }, sw)
      r.setModel(model); await tick()
      expect(load).not.toHaveBeenCalled()
      expect(r.getState()).toEqual({ status: 'off' })
    }
  })
})

describe('uruchomienie modułu', () => {
  it('opis modułu jest sprawdzany przed uruchomieniem', () => {
    expect(moduleProblem(mod())).toBeNull()
    expect(moduleProblem(undefined)).toMatch(/nie eksportuje/)
    expect(moduleProblem({ activate() {} })).toMatch(/manifest/)
    expect(moduleProblem(mod({ manifest: { id: 'Zła Nazwa', name: 'x', version: '1', requires: '^1.0' } }))).toMatch(/identyfikator/)
    expect(moduleProblem(mod({ manifest: { id: 'a', name: '', version: '1', requires: '^1.0' } }))).toMatch(/name/)
    expect(moduleProblem({ manifest: mod().manifest })).toMatch(/activate/)
  })
  it('zgodny moduł startuje po pierwszym przeliczeniu i dostaje interfejs w bieżącej wersji', async () => {
    const activate = vi.fn((host: { version: string }) => { expect(host.version).toBe(API_VERSION); return { slots: {} } })
    const { r, load } = rt({ default: mod({ activate }) })
    const seen: string[] = []
    r.subscribe(() => seen.push(r.getState().status))
    expect(load).not.toHaveBeenCalled() // przed pierwszym przeliczeniem nic się nie dzieje
    r.setModel(model); await tick()
    expect(load).toHaveBeenCalledWith('https://app.example/portfel/m.js')
    expect(activate).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['loading', 'ready'])
    r.setModel(model); await tick()
    expect(load).toHaveBeenCalledTimes(1) // kolejne przeliczenia nie ładują modułu ponownie
  })
  it('moduł wymagający innej wersji głównej nie jest uruchamiany', async () => {
    const activate = vi.fn(() => ({ slots: {} }))
    const { r } = rt({ default: mod({ activate }, '^2.0') })
    r.setModel(model); await tick()
    expect(r.getState()).toEqual({ status: 'incompatible', name: 'Atrapa', requires: '^2.0' })
    expect(activate).not.toHaveBeenCalled()
  })
  it('błąd wczytania, zły plik i wyjątek w activate wyłączają moduł z komunikatem', async () => {
    const cases: [unknown, RegExp][] = [[{}, /nie eksportuje modułu/], [{ default: mod({ activate: () => { throw new Error('bum') } }) }, /bum/],
      [{ default: mod({ activate: async () => { throw new Error('później') } }) }, /później/], [{ default: mod({ activate: () => null as never }) }, /nie zwrócił/]]
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [file, msg] of cases) {
      const { r } = rt(file)
      r.setModel(model); await tick()
      const st = r.getState()
      expect(st.status).toBe('failed')
      expect(st.status === 'failed' && st.message).toMatch(msg)
    }
    const r = createRuntime({ devSwitch: () => './m.js', base: () => BASE, load: async () => { throw new Error('404') }, setting: async (_k, d) => d, series: async () => null, price: async () => null, wealth: async () => ({ items: [], rates: {}, index: null }) })
    r.setModel(model); await tick()
    expect(r.getState()).toMatchObject({ status: 'failed', message: '404' })
    quiet.mockRestore()
  })
  it('moduł jest powiadamiany o każdym kolejnym przeliczeniu; wyjątek w nasłuchu wyłącza moduł i woła dispose', async () => {
    let calls = 0, bad = false
    const dispose = vi.fn(), second = vi.fn()
    const { r } = rt({ default: mod({ activate: host => { host.ui.onChange(() => { calls++; if (bad) throw new Error('w nasłuchu') }); host.ui.onChange(second); return { slots: {}, dispose } } }) })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    r.setModel(model); await tick()
    expect(calls).toBe(0)
    r.setModel(model); r.setModel(model)
    expect(calls).toBe(2)
    bad = true
    r.setModel(model)
    expect(r.getState()).toMatchObject({ status: 'failed', name: 'Atrapa', message: 'w nasłuchu' })
    expect(dispose).toHaveBeenCalledTimes(1)
    r.setModel(model)
    expect(calls).toBe(3) // wyłączony moduł nie dostaje kolejnych powiadomień
    expect(second).toHaveBeenCalledTimes(2)
    quiet.mockRestore()
  })
  it('prośba o otwarcie widoku trafia do aplikacji i jest jednorazowa; zakończony nasłuch nie jest wołany', async () => {
    let host!: import('../../src/ext/api-v1').HostApi
    const { r } = rt({ default: mod({ activate: h => { host = h; return { slots: {} } } }) })
    r.setModel(model); await tick()
    const open = vi.fn(), off = r.onOpenView(open)
    host.ui.openView()
    expect(open).toHaveBeenCalledTimes(1)
    expect(r.takeViewRequest()).toBe(true)
    expect(r.takeViewRequest()).toBe(false)
    off(); host.ui.openView()
    expect(open).toHaveBeenCalledTimes(1)
    const l = vi.fn(), stop = host.ui.onChange(l)
    stop(); r.setModel(model)
    expect(l).not.toHaveBeenCalled()
    // zmiana danych poza modelem (majątek poza rachunkami) daje to samo powiadomienie
    const w = vi.fn()
    host.ui.onChange(w)
    r.notify()
    expect(w).toHaveBeenCalledTimes(1)
  })
})
