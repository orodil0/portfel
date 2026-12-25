import readXlsx from 'read-excel-file/universal-single-thread'
// Wersja legacy pdf.js: zawiera polyfille (np. Uint8Array.toHex), bez których starsze Chromium/Brave odrzucają PDF (#33).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { db, getMeta } from './db'
import type { Sheet } from './core/parsers/xtb'
import { type Aliases } from './core/parsers/columns'
import { ImportNeedsDecision, ImportNeedsMapping, type ReplaceConsent, type ImportRead } from './brokers/xtb/decisions'
import { linesFromItems } from './core/parsers/pdf'
import { recognize, commit, ImportBatch, type ImportContext, type Recognized } from './brokers'
import { ensureAccount, recordIssues } from './brokers/store'
import { ImportNeedsAccount, ImportAliasConflict, ImportNeedsOverlap, type AccountAliases, type NewFileAccount, type ManualTarget } from './brokers/account'
import { decodeText } from './core/decode'
import { resolvedWholeFile, reimportClose, openedAt, contentPrint, fallbackPrint, isFallbackPrint, type FailedFile } from './core/issueClose'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export { ImportBatch }
export { ensureAccount, recordIssues, ImportNeedsAccount, ImportAliasConflict, ImportNeedsDecision, ImportNeedsMapping, ImportNeedsOverlap }
export type { ReplaceConsent, ImportRead }
export type { AccountAliases, NewFileAccount, ManualTarget }
export type { MismatchScope } from './brokers/store'

/** #240: odcisk zawartości pliku; gdy pliku nie da się odczytać – wartość zastępcza z rozmiaru i daty zmiany. */
export async function filePrint(file: File): Promise<string> {
  try { return contentPrint(new Uint8Array(await file.arrayBuffer())) } catch { return fallbackPrint(file.size, file.lastModified) }
}

/** Plik, którego nie udało się wczytać w całości. Zwraca odcisk zawartości, pod którym zapisano sprawę. */
export async function recordFileFailure(file: File, reason: string, print?: string): Promise<string> {
  print ??= await filePrint(file)
  await recordIssues(file.name, '?', undefined, [{ where: `cały plik (${Math.round(file.size / 1024)} kB, zmieniony ${new Date(file.lastModified).toISOString().slice(0, 10)})`, raw: file.name, reason, level: 'error', print }])
  return print
}

async function pdfText(file: File) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) pages.push(linesFromItems((await (await doc.getPage(i)).getTextContent()).items as any))
  return pages.join('\n')
}

/** Szybkie rozpoznanie pliku przed importem – do listy „wybrane pliki”. */
export async function describeFile(file: File): Promise<{ label: string; ok: boolean }> {
  const name = file.name.toLowerCase()
  try {
    if (name.endsWith('.xlsx')) {
      const sheets = (await readXlsx(file)) as unknown as Sheet[]
      return { label: recognize({ kind: 'sheets', sheets, fileName: file.name, aliases: await getMeta<Aliases>('columnAliases', {}) })!.label, ok: true }
    }
    if (name.endsWith('.csv') || name.endsWith('.txt')) {
      return { label: recognize({ kind: 'text', text: await decodeText(file) })!.label, ok: true }
    }
    if (name.endsWith('.pdf')) {
      const t = await pdfText(file)
      const r = recognize({ kind: 'pdf', text: t })
      if (r) return { label: r.label, ok: true }
      return { label: 'nieznany PDF – nie zostanie zaimportowany', ok: false }
    }
  } catch (e: any) { return { label: `nie da się odczytać pliku (${String(e?.message ?? e)})`, ok: false } }
  return { label: 'nieobsługiwany format', ok: false }
}

/** #243: chwila otwarcia otwartej sprawy „cały plik” tego błędnego pliku – zapamiętywana przy wskazywaniu poprawki. */
export async function openedStamp(file: string, print: string): Promise<string | undefined> {
  const [i] = resolvedWholeFile(await db.issues.filter(x => x.file === file).toArray(), { file, print })
  return i && openedAt(i)
}

/** 05/#230/#240: zamyka otwartą sprawę „cały plik” tego błędnego pliku (nazwa i odcisk zawartości) – wywoływane tylko, gdy użytkownik wskazał poprawiony plik z komunikatu o błędzie.
 *  Zwraca true, gdy sprawa tego pliku nadal jest otwarta (otwarta później niż powiązanie, #243). */
export async function closeWholeFile(failed: FailedFile) {
  const at = new Date().toISOString()
  return db.transaction('rw', db.issues, async () => {
    const rows = await db.issues.filter(x => x.file === failed.file).toArray()
    // #240 C: przy odcisku zastępczym i kilku sprawach nie wiadomo, której dotyczy poprawka – żadna nie zamyka się sama
    if (isFallbackPrint(failed.print) && resolvedWholeFile(rows, { file: failed.file, print: failed.print }).length > 1) return true
    const closing = resolvedWholeFile(rows, failed)
    for (const i of closing) await db.issues.update(i.id!, reimportClose(i, at))
    return resolvedWholeFile(rows, { file: failed.file, print: failed.print }).length > closing.length
  })
}

export type ImportOptions = Omit<ImportContext, 'file'>

/** Odczyt pliku do szkicu (moduł domu) i zapis (wspólny). */
const save = async (r: Recognized, ctx: ImportContext) => { const draft = r.read(ctx); return commit(draft, ctx, draft.print ?? await filePrint(ctx.file)) }

async function recognized(file: File): Promise<Recognized> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsx')) {
    const sheets = (await readXlsx(file)) as unknown as Sheet[]
    return recognize({ kind: 'sheets', sheets, fileName: file.name, aliases: await getMeta<Aliases>('columnAliases', {}) })!
  }
  if (name.endsWith('.pdf')) {
    const r = recognize({ kind: 'pdf', text: await pdfText(file) })
    if (!r) throw new Error('Nieznany PDF (obsługiwane: PKO Supermakler – wycena na dzień, raport wyceny portfela, raport instrumentów; mBank eMakler – portfel).')
    return r
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) return recognize({ kind: 'text', text: await decodeText(file) })!
  throw new Error(`${file.name}: nieobsługiwany format`)
}

export async function importFile(file: File, opt: ImportOptions = {}): Promise<string> {
  return save(await recognized(file), { file, ...opt })
}

/** Kolejność plików w paczce: pliki bez numeru rachunku po pozostałych – rachunek z raportu albo historii powstaje wcześniej. */
export async function importOrder(files: File[]): Promise<File[]> {
  const late = new Set<File>()
  for (const f of files) if (/\.(csv|txt)$/i.test(f.name)) { try { if (recognize({ kind: 'text', text: await decodeText(f) })?.late) late.add(f) } catch { /* nieczytelny plik zgłosi błąd przy imporcie */ } }
  return late.size ? [...files.filter(f => !late.has(f)), ...files.filter(f => late.has(f))] : files
}
