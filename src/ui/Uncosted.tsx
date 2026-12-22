import { symLabel } from '../core/assetId'
import type { Model } from '../model'
import { zl, qty, date } from '../fmt'

/**
 * #160: sprzedaże, dla których w historii nie ma zakupu (całości albo części sztuk). Koszt tych sztuk jest nieznany, a przychód znany.
 * Karta pokazuje walor, brakującą ilość i sposób uzupełnienia; liczby zależne (wynik, stopa, podatek) są przy niej oznaczane jako niepełne.
 */
export function UncostedSales({ m, keep = () => true, year, taxedOnly = false, effect }: { m: Model; keep?: (account: string) => boolean; year?: number; taxedOnly?: boolean; effect: string }) {
  const rows = m.engine.sales.filter(s => s.missing && keep(s.account) && (year === undefined || s.year === year) && (!taxedOnly || s.wrapper === 'Zwykły'))
  if (!rows.length) return null
  const revenue = rows.reduce((s, x) => s + (x.missingRevenue ?? 0), 0)
  return (
    <div className="card warn small" id="sprzedaz-bez-zakupu">
      <b>Sprzedaż bez zakupu w historii: {rows.length}.</b> Nie znamy kosztu sprzedanych sztuk, więc {effect} Przychód ze sprzedaży jest znany ({zl(revenue)} z tych sztuk).
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Walor</th><th className="l">Rachunek</th><th className="l">Data sprzedaży</th><th>Sprzedano</th><th>Bez zakupu</th><th>Przychód z tej części</th></tr></thead>
        <tbody>{rows.map((s, i) => <tr key={i} data-uncosted={s.symbol}><td className="l"><b>{symLabel(s.symbol)}</b></td><td className="l">{m.engine.label(s.account)}</td><td className="l">{date(s.date)}</td>
          <td className="r">{qty(s.quantity)}</td><td className="r">{qty(s.missing!)} szt.</td><td className="r">{zl(s.missingRevenue ?? 0)}</td></tr>)}</tbody></table></div>
      <p><b>Jak uzupełnić:</b> dodaj wcześniejszy zakup w zakładce Transakcje (data przed sprzedażą, brakująca liczba sztuk i cena) albo zaimportuj starszą historię tego rachunku; przy raporcie brokera możesz utworzyć bilans otwarcia.
        Jeśli papiery naprawdę nabyłeś bez kosztu, dodaj zakup z ceną 0 – wtedy koszt zero jest udokumentowany i ostrzeżenie znika.</p>
    </div>)
}
