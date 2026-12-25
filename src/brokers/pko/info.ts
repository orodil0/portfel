import type { BrokerInfo } from '../types'

/** Operacje PKO mają źródło `csv`, więc dom nie ma własnej etykiety źródła. */
export const pkoInfo: BrokerInfo = { id: 'pko', name: 'PKO', plnIsGpw: true }
