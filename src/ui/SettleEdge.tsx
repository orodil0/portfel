import type { Model } from '../model'
import { symLabel } from '../core/assetId'
import { zl, date, sign } from '../fmt'
import { lastSettledSession, marketOf, MARKET_NAME, type Market } from '../core/settlement'
import type { YearEdgeSale } from '../core/tax'

const Rows = ({ rows }: { rows: YearEdgeSale[] }) => <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{rows.map((s, i) =>
  <li key={i} data-edge-sale>{date(s.date)} · <b>{symLabel(s.symbol)}</b> ({s.label}): rozrachunek {date(s.settles)}, dochód <span className={sign(s.income)}>{zl(s.income)}</span></li>)}</ul>

/**
 * Sprzedaże z ostatnich sesji roku: zlecenie w jednym roku, rozrachunek (przeniesienie własności) w następnym. Aplikacja liczy je w roku
 * rozrachunku – tak jak broker w PIT-8C. Karta wyjaśnia, dlaczego sprzedaż z grudnia jest w innym roku, niż wskazuje data zlecenia.
 */
export function SettleEdgeCard({ m, year }: { m: Model; year: number }) {
  const { out, into } = m.engine.yearEdge(year)
  const open = m.engine.sales.filter(s => s.year === year && s.rateOpen && s.wrapper === 'Zwykły')
  if (!out.length && !into.length && !open.length) return null
  const sum = (rows: YearEdgeSale[]) => rows.reduce((a, s) => a + s.income, 0)
  return (
    <div className="card small" id="przelom-roku" data-year-edge>
      <h3>Sprzedaże z przełomu roku</h3>
      {into.length > 0 && <div data-edge-into>
        <p><b>Zlecone w {year - 1} r., rozliczone w {year} r. – policzone tutaj, w {year} r.</b> ({into.length}, dochód razem {zl(sum(into))}):</p><Rows rows={into} /></div>}
      {out.length > 0 && <div data-edge-out>
        <p><b>Zlecone w {year} r., rozliczone dopiero w {year + 1} r. – policzone w {year + 1} r.</b> ({out.length}, dochód razem {zl(sum(out))}):</p><Rows rows={out} />
        <p>W zestawieniu za {year} r. ich nie ma.</p></div>}
      {open.length > 0 && <p data-edge-open>{open.length === 1 ? 'Jedna sprzedaż w walucie obcej czeka' : `Sprzedaże w walucie obcej (${open.length}) czekają`} na rozrachunek: kurs NBP jest wstępny (ostatni znany) i zmieni się po ukazaniu się tabeli z dnia roboczego przed rozrachunkiem.</p>}
      <p className="muted">Przychód ze sprzedaży papierów powstaje w chwili przeniesienia własności, czyli w dniu rozrachunku, a nie zlecenia. Aplikacja liczy więc rok i kurs NBP sprzedaży według dnia rozrachunku, tak jak broker w PIT-8C.
        Dzień rozrachunku jest wyliczony z kalendarza rynku (GPW i Europa: 2 dni robocze, USA: 1 dzień) i może się różnić u Twojego brokera – rozstrzyga PIT-8C.</p>
    </div>)
}

/** Wskazówka przed końcem roku: ostatni dzień sprzedaży rozliczanej jeszcze w tym roku, dla rynków, na których są pozycje opodatkowane. */
export function yearEndHint(year: number, holdings: { symbol: string; priceCurrency: string | null }[]): string {
  const markets = [...new Set(holdings.map(h => marketOf(h.symbol, h.priceCurrency ?? 'PLN')))] as Market[]
  const list = (markets.length ? markets : ['PL'] as Market[]).sort().map(k => `${MARKET_NAME[k]} – ${date(lastSettledSession(year, k))}`).join(', ')
  return `Koniec roku: ostatni dzień sprzedaży rozliczanej jeszcze w ${year} r.: ${list}. Późniejsza sprzedaż rozliczy się w ${year + 1} r. i tam ją policzę (liczy się dzień rozrachunku, tak jak w PIT-8C) – nie obniży już podatku za ${year} r.`
}
