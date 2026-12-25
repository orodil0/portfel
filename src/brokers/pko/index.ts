import { coverOf } from '../../core/issueClose'
import { hash } from '../hash'
import { issuesNote } from '../notes'
import type { BrokerModule, Draft } from '../types'
import { detectPkoRaport, detectPkoWycena, parsePkoRaport, parsePkoWycena } from './reports'
import { detectPkoOrders, parsePkoOrders } from './orders'
import { detectPko, parsePko } from './pdf'
import { pkoInfo } from './info'

export const pko: BrokerModule = {
  info: pkoInfo,
  recognize(content) {
    if (content.kind === 'sheets') return null
    const { kind, text } = content
    if (kind === 'text') return detectPkoOrders(text) ? { label: 'PKO – historia zleceń (przy imporcie zapytam o rachunek)', late: true, read: c => orders(text, c.file.name) } : null
    if (detectPkoWycena(text)) return { label: 'PKO – wycena na dzień', read: () => valuationDay(text) }
    if (detectPkoRaport(text)) return { label: 'PKO – raport wyceny portfela', read: () => valuationReport(text) }
    return detectPko(text) ? { label: 'PKO – raport instrumentów', read: () => instruments(text) } : null
  }
}

/** Raport rachunku bez operacji. */
const report: Pick<Draft, 'broker' | 'routing' | 'idsFrom' | 'rows' | 'ids'> = { broker: 'PKO', routing: 'file', idsFrom: 'broker', rows: [], ids: () => [] }

function valuationDay(text: string): Draft {
  const w = parsePkoWycena(text), s = w.snapshot
  return { ...report, accounts: [{ broker: 'PKO', number: s.number }], snapshot: s, problems: { rows: w.problems },
    message: o => `PKO: wycena na ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${s.cash !== undefined ? `, środki ${s.cash.toFixed(2)} PLN` : ''}${issuesNote(o.issues)}` }
}

function valuationReport(text: string): Draft {
  const r = parsePkoRaport(text)
  return { ...report, accounts: [{ broker: 'PKO', number: r.number }], valuations: r.days, problems: { rows: r.problems },
    message: o => r.days.length
      ? `PKO: dzienna wycena ${r.from}–${r.to}, ${r.days.length} dni (bez operacji – wpłaty i zakupy są w historii operacji)${issuesNote(o.issues)}`
      : `PKO: raport wyceny ${r.from}–${r.to} jest pusty (brak danych w tym okresie – rachunek mógł jeszcze nie istnieć)` }
}

function instruments(text: string): Draft {
  const s = parsePko(text)
  return { ...report, accounts: [{ broker: s.broker, number: s.number, wrapper: s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły' }], snapshot: s,
    message: () => `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji` }
}

/** PKO „Historia zleceń”: plik nie ma numeru rachunku, więc rachunek wskazuje użytkownik (chyba że te zlecenia już są w aplikacji). */
function orders(text: string, fileName: string): Draft {
  const f = parsePkoOrders(text)
  const ids = f.tx.map(t => ({ extId: t.extId! }))
  // rachunek zastępczy dla pliku bez numeru: powstaje tylko po jawnym wyborze „nowy, osobny rachunek”
  const number = `zlecenia-${hash(ids.map(x => x.extId).join(',')).slice(0, 6)}`, account = `PKO|${number}`
  return {
    broker: 'PKO', idsFrom: 'broker', accounts: [{ broker: 'PKO', number }],
    nothing: !f.tx.length && !f.problems.length ? `PKO (historia zleceń): brak wykonanych zleceń – pominięto ${f.skipped} niewykonanych, nic nie zapisano` : undefined,
    routing: { noNumber: { label: 'bez numeru (historia zleceń)', net: f.net } },
    rows: f.tx.map(t => ({ account, tx: t })), ids: () => ids, stamp: { file: fileName },
    problems: { rows: f.problems, cover: coverOf([...f.tx.map(t => t.date), ...f.problems.map(p => p.date)]) },
    message: o => `PKO (historia zleceń ${f.from}–${f.to}) → ${o.label}: ${o.added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} zleceń bez wykonania${f.partial ? `, ${f.partial} wykonane częściowo` : ''}. Uwaga: plik nie ma cen wykonania, prowizji, wpłat ani obligacji – cena = limit zlecenia, dzień = ważność zlecenia${issuesNote(o.issues)}${o.opened ? '; pozostałe pozycje i wolne środki uzupełniono bilansem otwarcia z raportu' : ''}`,
  }
}
