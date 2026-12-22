/**
 * Podgląd modułu przed podpięciem do aplikacji: `npm run dev`, adres /src/mapping/demo.html.
 * Używa prawdziwego importera i bazy aplikacji z tego adresu (localhost) – dokładnie tak, jak po podpięciu.
 * Strona nie wchodzi do wersji produkcyjnej (budowany jest tylko index.html).
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import readXlsx from 'read-excel-file/universal-single-thread'
import '../styles.css'
import { importFile } from '../importer'
import { db } from '../db'
import { ManualMapping, canOfferMapping, type XlsxReader } from './index'

function Demo() {
  const [held, setHeld] = useState<{ file: File; reason: string } | null>(null)
  const [log, setLog] = useState<string[]>([])
  const pick = async (file: File) => {
    try { const msg = await importFile(file); setLog(l => [...l, `✓ ${msg}`]) }
    catch (e: any) {
      const reason = e?.message ?? String(e)
      // krok 1: aplikacja zwraca błąd; krok 2: proponuje ręczne mapowanie
      if (canOfferMapping(file.name)) setHeld({ file, reason }); else setLog(l => [...l, `✗ ${file.name}: ${reason}`])
    }
  }
  return (
    <div className="app" style={{ maxWidth: 900, margin: '0 auto', padding: 12 }}>
      <h2>Ręczne mapowanie pliku – podgląd modułu</h2>
      <div className="card">
        <label className="drop">Wybierz plik (CSV, TXT, XLSX)
          <input type="file" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f) }} />
        </label>
        {held && <ManualMapping key={held.file.name + held.file.size} file={held.file} reason={held.reason} importFile={importFile} readXlsx={readXlsx as unknown as XlsxReader}
          onClose={async msg => { setHeld(null); setLog(l => [...l, msg ? `✓ ${msg} (operacji w bazie: …)` : `– ${held.file.name}: pominięty`]); const n = await db.tx.count(); setLog(l => l.map(x => x.replace('…', String(n)))) }} />}
        {log.length > 0 && <ul className="small">{log.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Demo />)
