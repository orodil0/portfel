import { useState, type ReactNode, type HTMLAttributes } from 'react'

/** Wiersz tabeli, który na telefonie pokazuje nazwę i skrót, a resztę komórek po rozwinięciu; od 600 px zwykły wiersz tabeli.
 *  `desk` – treść pierwszej komórki od 600 px, gdy ma być bogatsza niż sama nazwa. */
export function ExpandRow({ name, summary, desk, children, className, ...tr }: { name: ReactNode; summary: ReactNode; desk?: ReactNode; children: ReactNode } & HTMLAttributes<HTMLTableRowElement>) {
  const [open, setOpen] = useState(false)
  return (
    <tr {...tr} className={[className, open ? 'open' : ''].filter(Boolean).join(' ')}>
      <td className="l"><div className="desk">{desk ?? name}</div>
        <button className="exp" aria-expanded={open} onClick={() => setOpen(o => !o)}><b>{name}</b><span className="sum">{summary}</span></button></td>
      {children}
    </tr>)
}
