import type { Model } from '../model'
import { symLabel } from '../core/assetId'
import { zl, date, sign } from '../fmt'
import { lastSettledSession, marketOf, MARKET_NAME, type Market } from '../core/settlement'
import type { YearEdgeSale } from '../core/tax'

const Rows = ({ rows }: { rows: YearEdgeSale[] }) => <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{rows.map((s, i) =>
  <li key={i} data-edge-sale>{date(s.date)} · <b>{symLabel(s.symbol)}</b> ({s.label}): rozrachunek {date(s.settles)}, dochód <span className={sign(s.income)}>{zl(s.income)}</span></li>)}</ul>

/**
 * Sprzedaże z ostatnich sesji roku: aplikacja liczy je w roku transakcji, a rozrachunek (przeniesienie własności) wypada w roku następnym,
 * więc broker wykaże je zwykle w PIT-8C za rok następny. Karta tylko ostrzega i wskazuje pozycje do porównania – liczenie się nie zmienia.
 */
export function SettleEdgeCard({ m, year }: { m: Model; year: number }) {
  const { out, into } = m.engine.yearEdge(year)
  if (!out.length && !into.length) return null
  const sum = (rows: YearEdgeSale[]) => rows.reduce((a, s) => a + s.income, 0)
  return (
    <div className="card held" id="przelom-roku" data-year-edge>
      <h3>Sprzedaże z przełomu roku – porównaj z PIT-8C</h3>
      {out.length > 0 && <div className="small" data-edge-out>
        <p><b>Policzone tutaj w {year} r., rozliczone dopiero w {year + 1} r.</b> ({out.length}, dochód razem {zl(sum(out))}):</p><Rows rows={out} />
        <p>Przychód ze sprzedaży papierów powstaje w chwili przeniesienia własności, czyli w dniu rozrachunku, a nie zlecenia. Broker wykaże więc te sprzedaże zwykle w PIT-8C za {year + 1} r.
          Jeśli tak będzie, dochód i podatek za {year} r. będą inne niż tutaj o kwoty z tej listy.</p></div>}
      {into.length > 0 && <div className="small" data-edge-into>
        <p><b>Policzone tutaj w {year - 1} r., rozliczone w {year} r.</b> ({into.length}, dochód razem {zl(sum(into))}):</p><Rows rows={into} />
        <p>Broker wykaże je zwykle w PIT-8C za {year} r. – w zestawieniu powyżej ich nie ma.</p></div>}
      <p className="small muted">Aplikacja liczy rok i kurs NBP według dnia transakcji. Dzień rozrachunku jest wyliczony z kalendarza rynku (GPW i Europa: 2 dni robocze, USA: 1 dzień) i może się różnić u Twojego brokera – rozstrzyga PIT-8C.</p>
    </div>)
}

/** Wskazówka przed końcem roku: ostatni dzień sprzedaży rozliczanej jeszcze w tym roku, dla rynków, na których są pozycje opodatkowane. */
export function yearEndHint(year: number, holdings: { symbol: string; priceCurrency: string | null }[]): string {
  const markets = [...new Set(holdings.map(h => marketOf(h.symbol, h.priceCurrency ?? 'PLN')))] as Market[]
  const list = (markets.length ? markets : ['PL'] as Market[]).sort().map(k => `${MARKET_NAME[k]} – ${date(lastSettledSession(year, k))}`).join(', ')
  return `Koniec roku: ostatni dzień sprzedaży rozliczanej jeszcze w ${year} r.: ${list}. Późniejszą sprzedaż broker wykaże zwykle w PIT-8C za ${year + 1} r. (liczy się dzień rozrachunku), a aplikacja nadal policzy ją w ${year} r.`
}
