import { useState, type ReactNode } from 'react'

/** Wiersz tabeli, który na telefonie pokazuje nazwę i skrót, a resztę komórek po rozwinięciu; od 600 px zwykły wiersz tabeli. */
export function ExpandRow({ name, summary, children }: { name: string; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <tr className={open ? 'open' : ''}>
      <td className="l"><span className="desk">{name}</span>
        <button className="exp" aria-expanded={open} onClick={() => setOpen(o => !o)}><b>{name}</b><span className="sum">{summary}</span></button></td>
      {children}
    </tr>)
}
