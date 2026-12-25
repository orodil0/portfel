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
  /** XTB: zgoda z karty wstrzymanego importu (ImportNeedsDecision.consent; samo `true` nie wystarcza do usunięcia danych),
   *  układ kolumn wskazany przez użytkownika i czy go zapamiętać. */
  force?: ReplaceConsent
  layout?: Partial<XtbLayout>
  remember?: boolean
  /** #71: decyzja z karty wyboru rachunku: rachunek z pliku → rachunek docelowy (ten sam klucz = nowy, osobny rachunek). */
  accounts?: AccountAliases
  /** #71 B: wiersze zbieżne z dawnym celem, które użytkownik jawnie uznał za odrębne operacje (identyfikatory z karty). */
  distinct?: string[]
  /** #72: przypisania rachunków widziane przy wyświetleniu karty (ImportNeedsAccount.seen) – zmiana od tej chwili przerywa zapis. */
  seen?: Record<string, string | null>
  /** #72: rachunki z pliku istniejące przy wyświetleniu karty (ImportNeedsAccount.existed) – powstanie rachunku od tej chwili wstrzymuje zapis na inny cel. */
  existed?: string[]
  /** Paczka kilku plików: kontrolę mBank z raportem robimy raz, po wszystkich (`ImportBatch.finish`). */
  batch?: ImportBatch
  /**
   * #72: rachunki docelowe, na których po dopisaniu pliku ma powstać bilans otwarcia z ręcznego stanu. Bilans i jego oznaczenie
   * zapisują się W TEJ SAMEJ transakcji co operacje, przypisanie i powiązanie – błąd w dowolnym kroku zostawia stan sprzed importu.
   */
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
