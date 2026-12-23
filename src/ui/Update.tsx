/** Informacja o nowej wersji interfejsu i przycisk „Przeładuj interfejs”. */
import { useEffect, useState } from 'react'
import { BUILD, publishedBuild, reloadInterface } from '../reload'

/** Sprawdza wersję na serwerze: przy starcie, po powrocie do karty i co 10 minut. */
export function useNewVersion() {
  const [next, setNext] = useState<string | null>(null)
  useEffect(() => {
    if (BUILD === 'dev') return
    let live = true
    const check = () => publishedBuild().then(v => { if (live && v && v !== BUILD) setNext(v) })
    check()
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVis)
    const id = setInterval(check, 10 * 60_000)
    return () => { live = false; document.removeEventListener('visibilitychange', onVis); clearInterval(id) }
  }, [])
  return next
}

export function ReloadButton({ primary }: { primary?: boolean }) {
  const [busy, setBusy] = useState(false)
  return <button className={primary ? 'primary' : ''} disabled={busy} onClick={() => { setBusy(true); reloadInterface() }}>{busy ? 'Przeładowuję…' : 'Przeładuj interfejs'}</button>
}

/** Wąska belka na samej górze każdej zakładki: nowa wersja + przycisk. Szczegóły zostają w kafelku „Wersja aplikacji”. */
export function UpdateBar({ next }: { next: string | null }) {
  if (!next) return null
  return (<div className="updatebar" role="status"><span><b>Jest nowa wersja aplikacji.</b><span className="more"> Dane zostają na urządzeniu.</span></span><ReloadButton primary /></div>)
}

/** Kafelek „Wersja aplikacji” (widok „Dane i ustawienia”): tu pojawia się też informacja o nowej wersji (obok belki na górze). */
export function VersionCard({ next }: { next: string | null }) {
  return (<div className={'card' + (next ? ' update' : '')} role={next ? 'status' : undefined}><h3>Wersja aplikacji</h3>
    {next && <p><b>Jest nowa wersja aplikacji.</b> <span className="small muted">Twoje dane zostają na urządzeniu – wymieniany jest tylko interfejs.</span></p>}
    <div className="row"><span className="small">Wczytana wersja: <b>{BUILD}</b>{next ? <> · na serwerze jest nowsza: <b>{next}</b></> : BUILD !== 'dev' && <> · aktualna</>}</span><ReloadButton primary={!!next} /></div>
    <p className="small muted">Przycisk pobiera świeże pliki interfejsu i wczytuje aplikację od nowa. Dane portfela (operacje, ceny, ustawienia) nie są ruszane.</p></div>)
}
