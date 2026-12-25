/**
 * Zmyślony dom maklerski: moduł tylko czyta plik i oddaje szkic. Nie importuje bazy ani zapisu – tak jak moduły w src/brokers.
 * Plik: pierwszy wiersz „DOM ZMYSLONY;<numer rachunku>”, potem „id;data;typ;walor;ilość;cena;kwota”.
 */
import type { BrokerModule, Draft } from '../../../../src/brokers/types'
import { hash } from '../../../../src/brokers/hash'
import { issuesNote } from '../../../../src/brokers/notes'
import { warsawIso } from '../../../../src/core/warsaw'
import type { Tx } from '../../../../src/core/types'
import { zmyslonyInfo } from './info'

const HEAD = /^DOM ZMYSLONY;(\d+)$/

export const zmyslony: BrokerModule = {
  info: zmyslonyInfo,
  recognize(content) {
    if (content.kind !== 'text' || !HEAD.test(content.text.split('\n')[0].trim())) return null
    const { text } = content
    return { label: 'Zmyślony – historia operacji', read: ctx => history(text, ctx.file.name) }
  }
}

function history(text: string, fileName: string): Draft {
  const [head, ...lines] = text.split('\n').map(l => l.trim()).filter(Boolean)
  const number = HEAD.exec(head)![1], account = `Zmyślony|${number}`
  const rows = lines.map((l, i) => {
    const [id, day, type, symbol, quantity, price, amount] = l.split(';')
    const tx: Omit<Tx, 'account' | 'id'> = { date: warsawIso(day), type: type as Tx['type'], ...(symbol ? { symbol } : {}), quantity: Number(quantity || 0), price: Number(price || 0), currency: 'PLN', fee: 0, amount: Number(amount || 0), source: 'csv' }
    return { account, line: i + 2, tx, extId: `zm:${number}:${id}` }
  })
  return {
    broker: 'Zmyślony', routing: 'ask', idsFrom: 'broker', print: hash(text), accounts: [{ broker: 'Zmyślony', number }],
    rows: rows.map(({ extId: _id, ...r }) => r), ids: () => rows.map(r => ({ extId: r.extId })), stamp: { file: fileName },
    problems: { rows: [] },
    message: o => `Zmyślony: ${o.added} nowych operacji (z ${rows.length})${o.note}${issuesNote(o.issues)}`,
  }
}
