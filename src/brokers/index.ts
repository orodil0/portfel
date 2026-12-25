/** Lista modułów domów maklerskich w kolejności rozpoznawania. Ładowana razem z importem (leniwie). */
import type { BrokerModule, FileContent, Recognized } from './types'
import { pko } from './pko'
import { mbank } from './mbank'

export * from './types'
export const BROKERS: BrokerModule[] = [pko, mbank]

export function recognize(content: FileContent): Recognized | null {
  for (const b of BROKERS) { const r = b.recognize(content); if (r) return r }
  return null
}
