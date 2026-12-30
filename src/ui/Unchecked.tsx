/** #301: dopisek przy wyniku zbiorczym, który zawiera niesprawdzony koszt – liczby się nie zmieniają. */
export function UncheckedNote({ show }: { show: boolean | undefined }) {
  return show ? <div className="small muted" data-unchecked-sum style={{ fontWeight: 400 }}>zawiera niesprawdzony koszt – <a href="#brakujacy-koszt" onClick={e => e.stopPropagation()}>sprawdź</a></div> : null
}
