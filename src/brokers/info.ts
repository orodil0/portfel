/** Lekkie opisy domów maklerskich – bez parserów, więc mogą być w głównym pakiecie. Nowy dom: folder i wpis tutaj oraz w index.ts. */
import type { Tx } from '../core/types'
import type { BrokerInfo } from './types'
import { xtbInfo } from './xtb/info'
import { mbankInfo } from './mbank/info'
import { pkoInfo } from './pko/info'
import { csvInfo } from './csv/info'

export const BROKER_INFOS: BrokerInfo[] = [xtbInfo, mbankInfo, pkoInfo, csvInfo]
/** Cecha domu po nazwie zapisanej na rachunku. */
export const brokerInfo = (name: string) => BROKER_INFOS.find(b => b.name === name)
/** Etykiety źródeł operacji pochodzące z domów maklerskich. */
export const BROKER_SOURCE_LABEL = Object.fromEntries(BROKER_INFOS.flatMap(b => b.source && b.sourceLabel ? [[b.source, b.sourceLabel]] : [])) as Partial<Record<Tx['source'], string>>
