/** Lista modułów domów maklerskich w kolejności rozpoznawania. Ładowana razem z importem (leniwie). */
import type { BrokerModule, FileContent, Recognized } from './types'
import { xtb } from './xtb'
import { pko } from './pko'
import { mbank } from './mbank'
import { csv } from './csv'

export * from './types'
export { commit, ImportBatch } from './commit'
export const BROKERS: BrokerModule[] = [xtb, pko, mbank, csv]

export function recognize(content: FileContent): Recognized | null {
  for (const b of BROKERS) { const r = b.recognize(content); if (r) return r }
  return null
}
