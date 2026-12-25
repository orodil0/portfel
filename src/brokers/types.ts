import type { Tx } from '../core/types'
import type { AccountAliases } from './account'
import type { Sheet } from '../core/parsers/xtb'
import type { Aliases } from '../core/parsers/columns'
import type { XtbLayout } from './xtb/ledger'
import type { ReplaceConsent } from './xtb/decisions'

export type BrokerId = 'xtb' | 'pko' | 'mbank' | 'csv'

export interface BrokerInfo {
  id: BrokerId
  /** Nazwa zapisywana w polu `broker` rachunku. */
  name: string
  /** Źródło operacji (`Tx.source`) i jego nazwa w interfejsie. */
  source?: Tx['source']
  sourceLabel?: string
  /** Symbole bez sufiksu w PLN na rachunkach tego domu to GPW. */
  plnIsGpw: boolean
}

/** Treść pliku odczytana raz, wspólna dla wszystkich domów. */
export type FileContent =
  | { kind: 'text' | 'pdf'; text: string }
  | { kind: 'sheets'; sheets: Sheet[]; fileName: string; aliases: Aliases }

export interface ImportContext {
  file: File
  batch?: ImportBatch
  /** XTB: zgoda z karty wstrzymanego importu, układ kolumn wskazany przez użytkownika i czy go zapamiętać. */
  force?: ReplaceConsent
  layout?: Partial<XtbLayout>
  remember?: boolean
  /** Decyzje z karty wyboru rachunku: rachunek z pliku → rachunek docelowy. */
  accounts?: AccountAliases
  /** Rachunki, dla których w tym samym zapisie utworzyć bilans otwarcia. */
  opening?: string[]
}

/** Plik rozpoznany przez dom: opis na listę wybranych plików i odczyt z zapisem. */
export interface Recognized {
  label: string
  run(ctx: ImportContext): Promise<string>
}

export interface BrokerModule {
  info: BrokerInfo
  recognize(content: FileContent): Recognized | null
}

/** Kontrola z raportem odkładana na koniec paczki plików. */
export interface BatchCheck { finish(): Promise<string[]> }

export class ImportBatch {
  private checks = new Map<BrokerInfo, BatchCheck>()
  check<T extends BatchCheck>(info: BrokerInfo, make: () => T): T {
    let c = this.checks.get(info) as T | undefined
    if (!c) this.checks.set(info, c = make())
    return c
  }
  /** Także gdy paczka została przerwana. Błąd kontroli jednego domu nie zatrzymuje pozostałych. */
  async finish(): Promise<string[]> {
    const out: string[] = []
    for (const [info, c] of this.checks) {
      try { out.push(...await c.finish()) }
      catch { out.push(`⚠ ${info.name}: nie udało się sprawdzić zgodności historii z raportem – wczytaj historię transakcji jeszcze raz.`) }
    }
    this.checks.clear()
    return out
  }
}
