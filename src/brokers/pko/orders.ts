import type { ImportProblem, Tx } from '../../core/types'
import { warsawIso } from '../../core/warsaw'

/** PKO Supermakler: eksport CSV „Historia zleceń” (UTF-8, separator „;”).
 *  Plik opisuje ZLECENIA, a nie transakcje: nie ma numeru rachunku, ceny wykonania, daty wykonania ani prowizji.
 *  Bierzemy tylko wykonaną część zlecenia („Ilość wykonana” > 0) i przyjmujemy: cena = limit, dzień = „Ważność”, prowizja 0.
 *  To przybliżenie – każda operacja dostaje notatkę, a zlecenia bez limitu ceny trafiają do „Do poprawy”.
 *  Wpłat, wypłat, dywidend i obligacji skarbowych w tym pliku nie ma. */

const HEAD = ['Id zlecenia', 'Walor', 'Giełda', 'Waluta notowania', 'Oferta', 'Ilość', 'Ilość wykonana', 'Typ zlecenia', 'Limit ceny', 'Waluta Limit ceny', 'Stan', 'Ważność']
const clean = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r/g, '')
export const detectPkoOrders = (text: string) => clean(text).split('\n')[0].split(';').map(s => s.trim()).join(';') === HEAD.join(';')

export interface PkoOrders {
  tx: Omit<Tx, 'account'>[]
  /** Zlecenia bez wykonania (odrzucone, unieważnione, zamknięte) – pominięte. */
  skipped: number
  /** Zlecenia wykonane tylko w części. */
  partial: number
  from: string; to: string
  /** Kupno minus sprzedaż na walor – do wskazania rachunku, do którego plik pasuje. */
  net: Record<string, number>
  problems: ImportProblem[]
}

const plNum = (s: string) => { const t = s.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN }

export function parsePkoOrders(text: string): PkoOrders {
  if (!detectPkoOrders(text)) throw new Error('To nie jest eksport PKO „Historia zleceń”.')
  const tx: PkoOrders['tx'] = [], problems: ImportProblem[] = [], net: Record<string, number> = {}
  let skipped = 0, partial = 0
  clean(text).split('\n').forEach((line, i) => {
    if (i === 0 || !line.trim()) return
    const c = line.split(';').map(s => s.trim())
    // #230: data z kolumny „Ważność”, gdy da się ją odczytać – bez niej ponowny import nie potrafi stwierdzić, że obejmuje ten wiersz
    const when = c.length === HEAD.length ? /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(c[HEAD.length - 1]) : null
    const bad = (reason: string) => problems.push({ where: `linia ${i + 1}`, raw: line.trim(), reason, level: 'error', ...(when ? { date: `${when[3]}-${when[2]}-${when[1]}` } : {}) })
    if (c.length !== HEAD.length) return bad(`wiersz ma ${c.length} pól zamiast ${HEAD.length}`)
    const [id, symbol, , ccy, side, qtyS, doneS, kind, limitS, limitCcy, state, valid] = c
    const qty = plNum(qtyS), done = plNum(doneS)
    if (isNaN(done) || isNaN(qty)) return bad('ilość nie jest liczbą')
    if (done === 0) { skipped++; return }
    const type = side === 'Kupno' ? 'BUY' : side === 'Sprzedaż' ? 'SELL' : null
    if (!type) return bad(`nieznana strona zlecenia: „${side}”`)
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(valid)
    if (!id || !symbol || !m) return bad('brak identyfikatora, waloru albo daty')
    const price = plNum(limitS)
    // zlecenie bez limitu (np. PKC) nie mówi, po ile je wykonano – nie zgadujemy
    if (isNaN(price) || price <= 0) return bad(`zlecenie ${kind} bez limitu ceny – plik nie podaje ceny wykonania; dodaj transakcję ręcznie`)
    const currency = limitCcy || ccy || 'PLN'
    if (done < qty) partial++
    net[symbol] = (net[symbol] ?? 0) + (type === 'BUY' ? done : -done)
    tx.push({ date: warsawIso(`${m[3]}-${m[2]}-${m[1]}`), type, symbol, quantity: done, price, currency, fee: 0, amount: 0, source: 'csv', extId: `pkozl:${id}`,
      note: `z historii zleceń PKO (${state.toLowerCase()}${done < qty ? `, wykonano ${done} z ${qty}` : ''}): cena = limit zlecenia, dzień = ważność zlecenia, bez prowizji` })
  })
  const days = tx.map(t => t.date.slice(0, 10)).sort()
  return { tx, skipped, partial, from: days[0] ?? '', to: days.at(-1) ?? '', net, problems }
}
