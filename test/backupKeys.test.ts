/** Nazwy odziedziczone po Object.prototype nie są ustawieniami. */
import { describe, it, expect } from 'vitest'
import { checkBackup } from '../src/core/backup'
import { editProblems, safeEdit } from '../src/core/validate'

describe('nieznane ustawienie w kopii o nazwie odziedziczonej po Object.prototype', () => {
  const file = (settings: unknown) => ({ app: 'portfel', version: 2, tx: [], accounts: [], settings })
  it('„constructor” jest odrzucane jak każde nieznane ustawienie', () => {
    expect(() => checkBackup(file({ constructor: { x: 1 } }))).toThrow(/nieznane ustawienie/)
  })
  it('„toString” daje czytelny komunikat o nieznanym ustawieniu, a nie przechodzi kontrolę', () => {
    expect(() => checkBackup(file({ toString: 1 }))).toThrow(/nieznane ustawienie/)
  })
  it('„__proto__” (JSON.parse tworzy własne pole) daje komunikat o nieznanym ustawieniu, nie błąd TypeError', () => {
    expect(() => checkBackup(JSON.parse('{"app":"portfel","version":2,"tx":[],"accounts":[],"settings":{"__proto__":{"a":1}}}'))).toThrow(/nieznane ustawienie/)
  })
})

it('korekta operacji też nie przyjmuje takich pól', () => {
  const e = JSON.parse('{"constructor":1,"toString":2,"__proto__":3,"price":5}')
  expect(editProblems(e)).toEqual(['niedozwolone pole constructor', 'niedozwolone pole toString', 'niedozwolone pole __proto__'])
  expect(safeEdit(e)).toEqual({ price: 5 })
})
