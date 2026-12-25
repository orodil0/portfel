/**
 * #52: wykaz operacji z przełomu roku do ręcznej kontroli. Tylko odczyt – przeglądanie niczego nie zapisuje
 * i żadna data nie jest przesuwana; „Pokaż wpis” prowadzi do operacji na liście, gdzie można ją otworzyć i poprawić.
 */
import { BROKER_SOURCE_LABEL } from '../brokers/info'
import type { Model } from '../model'
import { yearEdgeOps } from '../core/bookDay'
import { TX_PL, type Tx } from '../core/types'
import { useSort } from './sort'

const n2 = (v: number) => v.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const SOURCE_PL: Record<string, string> = { manual: 'wpis ręczny', csv: 'plik CSV', ...BROKER_SOURCE_LABEL }
/** Czas ścienny zapisany jak ISO → „31.12.2026 23:30”. */
const wall = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)} ${iso.slice(11, 16)}`

export function YearEdgeCard({ m, onShow }: { m: Model; onShow: (t: Tx) => void }) {
  const rows = yearEdgeOps(m.tx)
  const srt = useSort(rows, { data: r => r.tx.date, rok: r => r.year, rachunek: r => m.engine.label(r.tx.account), rodzaj: r => TX_PL[r.tx.type], kwota: r => r.tx.amount, zrodlo: r => SOURCE_PL[r.tx.source] ?? r.tx.source })
  if (!rows.length) return null
  const crossing = rows.filter(r => r.crossing).length
  return (
    <details className="card" id="przelom-roku">
      <summary><b>Operacje z przełomu roku do sprawdzenia ({rows.length})</b></summary>
      <p className="small">Operacje z 31 grudnia i 1 stycznia (czas polski) zapisane z pliku CSV, z mBanku albo ręcznie. Rok operacji decyduje o roku podatkowym i kursie NBP, a przy wcześniejszych importach godzina mogła zależeć od strefy czasowej urządzenia. <b>Obecność na liście nie oznacza błędu</b> – porównaj datę z wyciągiem brokera. Aplikacja niczego tu nie zmienia sama; jeśli data jest zła, otwórz wpis i popraw ją.
        {crossing > 0 && <> Wyróżnione ({crossing}): chwila zapisana w czasie uniwersalnym wypada w innym roku niż w czasie polskim.</>}</p>
      <div className="scroll"><table className="t small"><thead><tr>{srt.th('data', 'Data (czas polski)', 'l')}{srt.th('rok', 'Rok')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('rodzaj', 'Rodzaj', 'l')}{srt.th('kwota', 'Kwota')}{srt.th('zrodlo', 'Źródło', 'l')}<th></th></tr></thead><tbody>
        {srt.rows.map(r => { const t = r.tx; return (
          <tr key={t.id} data-crossing={r.crossing || undefined}>
            <td className="l">{r.crossing ? <b>{wall(t.date)}</b> : wall(t.date)}<div className="muted">zapis: {r.instant.slice(0, 16).replace('T', ' ')} UTC</div></td>
            <td className="r">{r.year}</td><td className="l">{m.engine.label(t.account)}</td>
            <td className="l">{TX_PL[t.type]}{t.symbol ? ` ${t.symbol}` : ''}</td>
            <td className="r">{['BUY', 'SELL'].includes(t.type) ? `${t.quantity} × ${n2(t.price)}` : n2(t.amount)} {t.currency}</td>
            <td className="l">{SOURCE_PL[t.source] ?? t.source}{t.file && <div className="muted">{t.file}</div>}</td>
            <td><button className="small" aria-label={`Pokaż wpis: ${TX_PL[t.type]} z ${wall(t.date)}`} onClick={() => onShow(t)}>Pokaż wpis</button></td>
          </tr>) })}
      </tbody></table></div>
    </details>
  )
}
