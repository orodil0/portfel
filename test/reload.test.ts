import { describe, expect, it } from 'vitest'
import { publishedBuild } from '../src/reload'

const res = (ok: boolean, body: unknown) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch

describe('wersja interfejsu', () => {
  it('czyta opublikowaną wersję z version.json', async () => {
    expect(await publishedBuild(res(true, { build: 'abc1234 · 2026-12-16 12:00 UTC' }), '/portfel/')).toBe('abc1234 · 2026-12-16 12:00 UTC')
  })
  it('brak sieci albo zły plik nie zgłasza nowej wersji', async () => {
    expect(await publishedBuild(res(false, {}), '/')).toBeNull()
    expect(await publishedBuild(res(true, { build: 5 }), '/')).toBeNull()
    expect(await publishedBuild((async () => { throw new Error('offline') }) as unknown as typeof fetch, '/')).toBeNull()
  })
})
