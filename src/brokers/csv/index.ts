import { parseCsv } from '../../core/parsers/csv'
import { hash } from '../hash'
import { issuesNote } from '../notes'
import type { BrokerModule, Draft, DraftAccount } from '../types'
import { csvIds } from './ids'
import { csvInfo } from './info'

/** Ostatni na liście: bierze każdy plik tekstowy, którego nie rozpoznał żaden dom. Inne kolumny niż w szablonie
 *  kończą się błędem UnknownCsvLayout – wtedy aplikacja proponuje ręczne mapowanie (src/mapping). */
export const csv: BrokerModule = {
  info: csvInfo,
  recognize(content) {
    if (content.kind !== 'text') return null
    const { text } = content
    return { label: 'CSV – według szablonu aplikacji', read: ctx => rowsDraft(text, ctx.file.name) }
  }
}

/**
 * Wiersze pliku jako szkic. Rachunek podaje każdy wiersz; nowy rachunek z pliku może być historią rachunku dodanego ręcznie,
 * więc o cel pyta wspólny zapis (#71 C). Identyfikator wiersza to skrót treści z rachunkiem docelowym i licznik wystąpień:
 * identyczne wiersze w jednym pliku to osobne transakcje, ponowny import nic nie dubluje (#2 A).
 */
function rowsDraft(text: string, fileName: string): Draft {
  const rows = parseCsv(text)
  const accounts = new Map<string, DraftAccount>()
  for (const r of rows) if (!accounts.has(`${r.broker}|${r.number}`)) accounts.set(`${r.broker}|${r.number}`, { broker: r.broker, number: r.number })
  const print = hash(text)
  return {
    broker: 'CSV', routing: 'ask', idsFrom: 'content', print, accounts: [...accounts.values()],
    rows: rows.map((r, i) => {
      const { broker, number, signFixed, dateDevice: _device, ...rest } = r
      return { account: `${broker}|${number}`, line: i + 2, tx: rest as Draft['rows'][number]['tx'],
        // A01: wpłata/wypłata ze znakiem przeciwnym do typu – zapisana ze znakiem typu, do wglądu w rejestrze
        ...(signFixed !== undefined ? { whenAdded: { where: `wiersz ${i + 2}`, date: r.date, amount: r.amount, currency: r.currency, level: 'warning' as const,
          raw: `${r.date.slice(0, 10)} ${r.type} ${signFixed} ${r.currency}`,
          reason: `zmieniono znak: ${r.type === 'DEPOSIT' ? 'wpłata' : 'wypłata'} ${signFixed} zapisana jako ${r.amount} (znak wynika z typu operacji)` } } : {}) }
    }),
    ids: target => csvIds(rows, target),
    stamp: { source: 'csv', file: fileName, batch: print, clock: 'pl' },
    message: o => `CSV: ${o.added} nowych transakcji (z ${rows.length})${o.note}${o.same ? `, ${o.same} już było w aplikacji` : ''}${o.skipped - o.held ? `, ${o.skipped - o.held} pominięto jako zapisane na innym rachunku` : ''}${o.held ? `, ${o.held} wstrzymano jako możliwe powtórzenie z inną godziną` : ''}${issuesNote(o.issues)}${o.opened ? '; pozostałe pozycje ręcznego stanu uzupełniono bilansem otwarcia' : ''}`,
  }
}
