import { symLabel } from '../core/assetId'
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { setMeta } from '../db'
import { useLive } from '../model'
import { BalanceChanged, createBalance, importLinks, previewAccountChoice, previewUndo, undoImportLink, UndoPlanChanged, type ChoicePreview, type LinkRow, type UndoPreview } from '../importLink'
import { importJournal, previewImportUndo, undoImport, ImportUndoChanged, type JournalRow, type UndoPreview as ImportUndoPreview } from '../importJournal'
import { TEMPLATE, UnknownCsvLayout, CsvRowErrors } from '../core/parsers/csv'
import type { FailedFile } from '../core/issueClose'
import { TX_PL, type TxType } from '../core/types'
import { zl, date, qty } from '../fmt'
import { BUILD, reloadForNewVersion } from '../reload'
import { canRead } from '../mapping/read'
import { ColumnMappingCard, type MappingHeld } from '../ui/ColumnMapping'
import { download, downloadBackup } from './shared'

/** Kreator ręcznego mapowania (src/mapping) – ładowany dopiero, gdy użytkownik dostanie taką propozycję. */
const ManualMapping = lazy(() => import('../mapping').then(m => ({ default: m.ManualMapping })))
/** Plik o nieznanym układzie czekający na ręczne mapowanie. */
type ManualHeld = { file: File; reason: string }
/** Rozszerzenia, które importer próbuje rozpoznać sam; pozostałe pliki tabelaryczne (np. .tsv) od razu dostają propozycję mapowania. */
const KNOWN_EXT = /\.(xlsx|pdf|csv|txt)$/i

/* ------------------------------------------------------------------ start */
export function Welcome() {
  return (
    <div className="app center">
      <div className="card welcome">
        <h1>Portfel</h1>
        <p>Łączy rachunki maklerskie (XTB, PKO BP, mBank i inne) w jeden widok i szacuje podatek Belki (PIT-38).</p>
        <ul>
          <li id="prywatnosc"><b>Twoje dane zostają na tym urządzeniu.</b> Operacje, kwoty, numery rachunków i pliki nie są nigdzie wysyłane. Aplikacja pobiera tylko dane publiczne, ale samo pytanie o nie coś zdradza:
            <ul>
              <li><b>notowania</b> – z serwera aplikacji: lista instrumentów i osobny plik dla każdego Twojego symbolu, więc serwer widzi, o które instrumenty pytasz;</li>
              <li><b>kursy walut</b> – z NBP (api.nbp.pl): waluty i zakres dat Twoich operacji;</li>
              <li><b>inflacja</b> – z Eurostatu: dane dla Polski od miesiąca, w którym zaczyna się Twoja historia.</li>
            </ul>
            Każdy z tych serwerów widzi też Twój adres IP. Bez internetu aplikacja działa na ostatnio pobranych danych.</li>
          <li>Wyniki to <b>szacunek</b>, nie doradztwo podatkowe ani inwestycyjne. Zawsze sprawdź PIT-8C od brokera.</li>
          <li>Zrób kopię zapasową (Dane i ustawienia › Eksportuj dane), bo wyczyszczenie danych przeglądarki usuwa portfel.</li>
        </ul>
        <button className="primary" onClick={() => setMeta('accepted', true)}>Rozumiem, zaczynamy</button>
      </div>
    </div>
  )
}

/** Wyniki importu trzymamy poza komponentem: po pierwszym pliku ekran startowy znika (są już dane),
 *  a komunikaty o kolejnych plikach muszą zostać widoczne. */
/** Błędny plik na ekranie importu; `chain` = wcześniejsze błędne próby, które ten plik miał poprawić (#240: udana poprawka zamyka cały łańcuch). */
interface RowFail extends FailedFile { rows: string[]; chain: FailedFile[] }
const sameFail = (a: FailedFile, b: FailedFile) => a.file === b.file && a.print === b.print
// z powtórzonych powiązań tego samego pliku obowiązuje najnowsze otwarcie sprawy (#243)
const uniqFails = (list: FailedFile[]) => list.filter((x, i) => list.findIndex(y => sameFail(x, y)) === i)
  .map(x => ({ file: x.file, print: x.print, opened: list.filter(y => sameFail(x, y)).map(y => y.opened ?? '').sort().at(-1) || undefined }))
/** Zamyka sprawy z łańcucha poprawek. `done` = karty do zdjęcia, `open` = pliki, których sprawa zostaje otwarta (#243).
 *  Bez potwierdzonego otwarcia (sprawa nie była otwarta w chwili wskazania poprawki albo odczyt się nie udał, #245) nic nie zamykamy. */
async function closeChain(imp: typeof import('../importer'), chain: FailedFile[]) {
  const done: FailedFile[] = [], open: FailedFile[] = []
  for (const x of chain) {
    const stays = await (x.opened ? imp.closeWholeFile(x) : imp.openedStamp(x.file, x.print).then(s => s !== undefined)).catch(() => true)
    ;(stays ? open : done).push(x)
  }
  return { done, open }
}
/** #246: dopisek „wpis w rejestrze” wolno dać tylko po udanym zapisie – po tej frazie podsumowanie poznaje też, że w rejestrze coś jest.
 *  `nothingSaved` = wiadomo, że operacje z pliku nie zostały zapisane; tylko wtedy radzimy od razu wczytać plik ponownie. */
const IN_REGISTER = 'wpis w Transakcje › Do poprawy'
const registerNote = (saved: Promise<unknown>, nothingSaved: boolean) => saved.then(() => IN_REGISTER, () => 'błędu nie udało się zapisać w rejestrze – ' + (nothingSaved
  ? 'wczytaj ten plik jeszcze raz' : 'sprawdź w historii transakcji, czy operacje z pliku się zapisały, a jeśli nie, wczytaj go jeszcze raz'))
const stillOpenLine = (open: FailedFile[]) => `ℹ Poprawka zapisana, ale sprawa pliku ${open.map(x => x.file).join(', ')} pozostała otwarta (Transakcje › Do poprawy).`
const failKey = (f: FailedFile) => `${f.print}\n${f.file}`
/** Powiązanie wstrzymanego importu z błędnymi próbami, które ma poprawić; `card` = błędny plik, z którego karty wskazano poprawkę (#242: karta wraca po „Anuluj” albo błędzie, jeśli jego sprawa nadal czeka). */
interface FixLink { chain: FailedFile[]; card?: FailedFile }
type Held = import('../importer').ImportNeedsDecision | import('../importer').ImportNeedsAccount | import('../importer').ImportNeedsOverlap | MappingHeld | ManualHeld
const importLog = (() => {
  let lines: string[] = [], busy = false, held: Held[] = [], fails: RowFail[] = []
  const subs = new Set<() => void>(), replaces = new WeakMap<File, FixLink>()
  /** #242: jedno miejsce powiązań prób – każdy błędny plik, którego sprawa czeka na poprawkę (nazwa + odcisk), z listą wcześniejszych prób; niezależnie od tego, czy jego karta jest akurat widoczna. Tylko pamięć sesji. */
  const waiting = new Map<string, RowFail>()
  const show = (f: FailedFile) => { const card = waiting.get(failKey(f)); if (card) fails = [...fails.filter(x => !sameFail(x, f)), card] }
  const settle = (gone: FailedFile[]) => { for (const g of gone) waiting.delete(failKey(g)); fails = fails.filter(x => !gone.some(g => sameFail(g, x))) }
  let snap = { lines, busy, held, fails }
  const emit = () => { snap = { lines, busy, held, fails }; subs.forEach(f => f()) }
  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } },
    get: () => snap,
    set: (l: string[], b = busy) => { lines = l; busy = b; if (!l.length) { held = []; fails = []; waiting.clear() } emit() },
    /** 05: plik z wadliwymi wierszami – osobna lista, po jednym komunikacie na wiersz. */
    fail: (f: RowFail) => { waiting.set(failKey(f), f); show(f); emit() },
    /** Udana poprawka: sprawy tych plików są zamknięte – znikają ich karty i powiązania. #240: tylko dla tego samego pliku (nazwa i zawartość) – inny błędny plik o tej samej nazwie zachowuje swoją kartę. */
    settle: (gone: FailedFile[]) => { settle(gone); emit() },
    /** Chowa kartę na czas importu (ponowny import tego pliku albo wskazana poprawka) i zwraca jej dane z listą wcześniejszych prób – także wtedy, gdy karta była już schowana. */
    take: (f: FailedFile) => { fails = fails.filter(x => !sameFail(x, f)); emit(); return waiting.get(failKey(f)) },
    /** Karta wraca, o ile sprawa pliku nadal czeka na poprawkę. */
    restore: (f: FailedFile) => { show(f); emit() },
    hold: (h: Held) => { held = [...held.filter(x => x.file !== h.file), h]; emit() },
    /**
     * #230/#239: poprawiony plik wskazany z komunikatu o błędzie – wpis „cały plik” zamyka się także wtedy, gdy import najpierw pyta
     * o rachunek, układ kolumn albo zastąpienie. Powiązanie dotyczy konkretnego pliku (obiektu), nie nazwy: inny plik o tej samej
     * nazwie, wczytany w międzyczasie, niczego nie zamyka.
     */
    replacing: (file: File, link: FixLink) => { replaces.set(file, link) },
    /** Kreator ręcznego mapowania przekazuje do importu nowy plik (w układzie szablonu) – powiązanie idzie razem z nim. */
    carry: (from: File, to: File) => { const failed = replaces.get(from); if (failed !== undefined && from !== to) { replaces.set(to, failed); replaces.delete(from) } },
    release: (h: Held, line: string) => {
      held = held.filter(x => x !== h); lines = [...lines, line]; emit()
      // ⏸ = import nadal czeka na decyzję (to samo powiązanie obowiązuje dalej); ✓ zamyka sprawę, każdy inny wynik ją zostawia
      const link = replaces.get(h.file)
      if (link === undefined || line.startsWith('⏸')) return
      replaces.delete(h.file)
      if (line.startsWith('✓')) {
        // #242: razem ze sprawami znikają karty i powiązania wszystkich prób z łańcucha
        void import('../importer').then(async imp => {
          const r = await closeChain(imp, link.chain)
          settle(r.done); r.open.forEach(show); if (r.open.length) lines = [...lines, stillOpenLine(r.open)]; emit()
        }).catch(() => {})
      } else if (link.card) { show(link.card); emit() } // „Anuluj” albo błąd: karta wraca tylko, gdy jej sprawa nadal czeka na poprawkę
    },
  }
})()
const useImportLog = () => useSyncExternalStore(importLog.subscribe, importLog.get)

/** @param from karta błędnego pliku, z której użytkownik wskazał poprawkę („Wybierz poprawiony plik”). */
async function importFiles(picked: File[], from?: RowFail) {
  // najpierw raporty stanu (PDF), potem historie – wtedy już pierwszy import porównuje historię z raportem,
  // a wynik nie zależy od kolejności wybrania plików
  let files = [...picked.filter(f => /\.pdf$/i.test(f.name)), ...picked.filter(f => !/\.pdf$/i.test(f.name))]
  const out: string[] = []
  importLog.set([`⟳ Importuję ${files.length} ${files.length === 1 ? 'plik' : 'plików'}…`], true)
  let imp: typeof import('../importer')
  try { imp = await import('../importer') } catch (e: any) {
    // Po wdrożeniu nowej wersji stara karta nie znajdzie modułu importu – przeładuj i poproś o ponowienie.
    importLog.set(['⟳ Wczytuję nową wersję aplikacji… Po przeładowaniu wybierz pliki jeszcze raz.'], false)
    if (!reloadForNewVersion()) importLog.set([`⚠ Nie udało się wczytać modułu importu (${String(e?.message ?? e)}). Odśwież stronę albo zamknij i otwórz aplikację.`], false)
    return
  }
  // #243/#245: chwila otwarcia to odczyt pomocniczy – gdy się nie uda, import trwa, a sprawa zostaje niepotwierdzona
  const stamp = (file: string, print: string) => imp.openedStamp(file, print).catch(() => undefined)
  // kilka plików naraz: kontrolę mBank z raportem robimy po wszystkich, bo kolejność lat nie może tworzyć różnic
  const batch = files.length > 1 ? new imp.ImportBatch() : undefined
  // plik bez numeru rachunku (historia zleceń) czytamy po pozostałych: rachunek z raportu powstaje wcześniej
  if (files.length > 1) files = await imp.importOrder(files).catch(() => files)
  for (const [i, f] of files.entries()) {
    // #245: nieprzewidziany błąd nie może zostawić ekranu w „Import w toku” – kończymy i wymieniamy pominięte pliki
    try {
      importLog.set([...out, `⟳ ${i + 1}/${files.length}: ${f.name}…`], true)
      // #240: ten sam plik (nazwa i zawartość) wczytywany ponownie – jego karta błędu znika; karta innego pliku o tej samej nazwie zostaje
      const print = await imp.filePrint(f), self = { file: f.name, print }
      // #242: ponowny import tego samego błędnego pliku nie gubi listy prób, które miał poprawić – odtworzona karta ją przejmuje
      const prev = importLog.take(self)
      // #243: wskazując poprawkę z karty, użytkownik dotyczy sprawy otwartej teraz (także ponownie w rejestrze); wcześniejsze próby zachowują swoje otwarcie
      const source = from && { ...from, opened: await stamp(from.file, from.print) }
      const chain = uniqFails([...(prev?.chain ?? []), ...(source ? [...source.chain, source] : [])]).filter(x => !sameFail(x, self))
      try {
        out.push('✓ ' + (await imp.importFile(f, { batch })))
        const r = await closeChain(imp, chain)
        importLog.settle([...r.done, self])
        r.open.forEach(importLog.restore) // karta, z której wskazano poprawkę, wraca, gdy jej sprawa zostaje otwarta
        if (r.open.length) out.push(stillOpenLine(r.open))
      } catch (e: any) {
        // wstrzymany import poprawionego pliku: sprawa zamknie się po jego zapisaniu
        if ((chain.length || from || prev) && (e instanceof imp.ImportNeedsDecision || e instanceof imp.ImportNeedsAccount || e instanceof imp.ImportNeedsOverlap || e instanceof imp.ImportNeedsMapping || (canRead(f.name) && (e instanceof UnknownCsvLayout || !KNOWN_EXT.test(f.name))))) importLog.replacing(f, { chain, card: from ?? prev })
        if (e instanceof imp.ImportNeedsDecision) { importLog.hold(e); out.push(`⏸ ${f.name}: wstrzymany, nic nie zmieniono – wybierz, co zrobić (poniżej)`); continue }
        if (e instanceof imp.ImportNeedsAccount) { importLog.hold(e); out.push(`⏸ ${f.name}: ${e.unknown.some(u => u.noNumber) ? 'plik bez numeru rachunku' : e.unknown.some(u => u.conflict) ? 'plik był wcześniej dopisywany do innego rachunku' : 'nowy rachunek w pliku'} – wybierz, gdzie zapisać operacje (poniżej), nic nie zmieniono`); continue }
        if (e instanceof imp.ImportNeedsOverlap) { importLog.hold(e); out.push(`⏸ ${f.name}: takie same operacje są już zapisane z pliku ${e.house ? 'domu maklerskiego' : 'CSV'} – zdecyduj, co z nimi zrobić (poniżej), nic nie zmieniono`); continue }
        if (e instanceof imp.ImportNeedsMapping) { importLog.hold({ file: e.file, sheets: e.sheets, need: e.need }); out.push(`⏸ ${f.name}: ${e.need.recognized ? 'nietypowy układ kolumn' : 'nieznany format'} – wskaż dane (poniżej), nic nie zmieniono`); continue }
        const msg = String(e?.message ?? e)
        // plik tabelaryczny o nieznanym układzie: zamiast samego błędu – propozycja ręcznego mapowania
        if (canRead(f.name) && (e instanceof UnknownCsvLayout || !KNOWN_EXT.test(f.name))) { importLog.hold({ file: f, reason: 'nieznany układ kolumn' }); out.push(`⏸ ${f.name}: nie rozpoznano układu pliku – możesz wskazać kolumny ręcznie (poniżej), nic nie zmieniono`); continue }
        const note = await registerNote(imp.recordFileFailure(f, msg, print), e instanceof CsvRowErrors)
        // poprawka, która sama ma błąd: jej karta pamięta wcześniejsze próby, żeby udany import zamknął wszystkie
        if (e instanceof CsvRowErrors) { importLog.fail({ file: f.name, print, opened: await stamp(f.name, print), rows: e.rows, chain }); out.push(`⚠ ${f.name}: nie zaimportowano, nic nie zapisano – ${e.rows.length === 1 ? '1 wiersz' : `${e.rows.length} wierszy`} do poprawy (poniżej; ${note})`); continue }
        // poprawka nie dała się wczytać z innego powodu: karta błędnego pliku wraca
        if (from ?? prev) importLog.restore((from ?? prev)!)
        out.push(`⚠ ${f.name}: nie zaimportowano – ${msg} (${note})`)
      }
    } catch {
      if (from) importLog.restore(from)
      importLog.restore({ file: f.name, print: await imp.filePrint(f).catch(() => '') })
      const skipped = files.slice(i + 1).map(x => x.name)
      out.push(`⚠ ${f.name}: import przerwany nieoczekiwanym błędem.${skipped.length ? ` Pominięte pliki: ${skipped.join(', ')}.` : ''} Sprawdź Transakcje i wczytaj ${skipped.length ? 'je' : 'plik'} ponownie.`)
      break
    }
  }
  out.push(...((await batch?.finish()) ?? []))
  const bad = out.filter(l => l.startsWith('⚠') || l.includes('do sprawdzenia')).length
  const held = out.filter(l => l.startsWith('⏸')).length
  const listed = out.some(l => l.includes(IN_REGISTER) || l.includes('do sprawdzenia'))
  importLog.set([...out, `Gotowe: ${out.filter(l => l.startsWith('✓')).length} z ${files.length} plików zaimportowanych${held ? `, ${held} wstrzymanych do Twojej decyzji` : ''}${bad ? `, ${bad} z uwagami${listed ? ' – szczegóły w Transakcje › Do poprawy' : ''}` : ''}.`], false)
}

/** Wynik ostatniego importu – widoczny na każdej zakładce, dopóki użytkownik go nie zamknie. */
/** „wiersz 2: brak ilości” → „Wiersz 2 · brak ilości”. */
const rowError = (r: string) => r.replace(/^wiersz (\d+): /, 'Wiersz $1 · ')
export function ImportLog() {
  const { lines, busy, held, fails } = useImportLog()
  if (!lines.length) return null
  return (
    <div className={`card small${lines.some(l => l.startsWith('⚠') || l.startsWith('⏸')) ? ' warn' : ''}`}>
      <div className="row"><b>{busy ? 'Import w toku' : 'Wynik importu'}</b>{!busy && <button onClick={() => importLog.set([], false)}>Zamknij</button>}</div>
      {lines.map((l, i) => <div key={i}>{l}</div>)}
      {fails.map(f => <div key={`${f.file}:${f.print}`} className="row-fail" data-row-fail={f.file} data-print={f.print}>
        <b>{f.file}: popraw w pliku i wybierz go ponownie</b>
        <ul>{f.rows.slice(0, 20).map((r, i) => <li key={i} data-row-error>{rowError(r)}</li>)}{f.rows.length > 20 && <li className="muted">… i {f.rows.length - 20} kolejnych</li>}</ul>
        {!busy && <label className="btn primary">Wybierz poprawiony plik<input type="file" hidden data-fixed-file accept=".csv,.txt" onChange={e => { const x = e.target.files?.[0]; e.target.value = ''; if (x) { importLog.take(f); void importFiles([x], f) } }} /></label>}
      </div>)}
      {held.map(h => 'reason' in h ? <ManualImport key={h.file.name + h.file.size} h={h} /> : 'need' in h ? <MappingImport key={h.file.name + h.file.size} h={h} /> : 'unknown' in h ? <AccountChoiceImport key={heldId(h)} h={h} /> : 'print' in h ? <OverlapImport key={heldId(h)} h={h} /> : <HeldImport key={h.file.name + h.file.size} h={h} />)}
    </div>
  )
}

/** Nieznany lub niepewny układ pliku: użytkownik wskazuje format i kolumny, potem import z tym układem. */
function MappingImport({ h }: { h: MappingHeld }) {
  const submit = async (layout: import('../brokers/xtb/ledger').XtbLayout, remember: boolean) => {
    const imp = await import('../importer')
    try { importLog.release(h, '✓ ' + (await imp.importFile(h.file, { layout, remember }))) }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsDecision) { importLog.release(h, `⏸ ${h.file.name}: układ przyjęty, import wstrzymany – wybierz, co zrobić (poniżej)`); importLog.hold(e); return }
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${String(e?.message ?? e)}`)
    }
  }
  const skip = async () => {
    const imp = await import('../importer')
    const note = await registerNote(imp.recordFileFailure(h.file, h.need.recognized ? 'nietypowy układ kolumn – pominięty przez użytkownika' : 'nierozpoznany format pliku'), true)
    importLog.release(h, `✗ ${h.file.name}: pominięto, dane bez zmian (${note})`)
  }
  return <ColumnMappingCard h={h} onSubmit={submit} onSkip={skip} onManual={() => importLog.hold({ file: h.file, reason: 'nieznany format' })} />
}

/** Ręczne mapowanie pliku o nieznanym układzie: kreator czyta plik, a zapis wykonuje zwykły import (plik w układzie szablonu). */
function ManualImport({ h }: { h: ManualHeld }) {
  /** Import przejęty przez kartę decyzji (pytanie o rachunek) – zamknięcie kreatora nie jest wtedy pominięciem pliku. */
  const [handed, setHanded] = useState(false)
  const close = async (msg?: string) => {
    if (msg) return importLog.release(h, `✓ ${h.file.name}: ${msg}`)
    if (handed) return importLog.release(h, `⏸ ${h.file.name}: mapowanie przyjęte, import czeka na wybór rachunku`)
    const imp = await import('../importer')
    const note = await registerNote(imp.recordFileFailure(h.file, 'nierozpoznany układ pliku – ręczne mapowanie pominięte'), true)
    importLog.release(h, `✗ ${h.file.name}: pominięto, dane bez zmian (${note})`)
  }
  return (
    <Suspense fallback={<div className="held small muted">Wczytuję kreator mapowania…</div>}>
      <ManualMapping file={h.file} reason={h.reason} build={BUILD}
        importFile={async f => (await import('../importer')).importFile(f)}
        readXlsx={async f => (await (await import('read-excel-file/universal-single-thread')).default(f)) as unknown as { sheet: string; data: unknown[][] }[]}
        // pytanie o rachunek albo o zastąpienie historii: przejmują je istniejące karty decyzji
        onHeld={e => { if (!(e instanceof Error) || !('unknown' in e || 'risk' in e || 'print' in e)) return false; importLog.carry(h.file, (e as Held).file); importLog.hold(e as Held); setHanded(true); return true }}
        onClose={close} />
    </Suspense>
  )
}

/** #72: kierunek różnicy między wyceną dziś a wyceną po utworzeniu bilansu. */
const balanceWord = (p: UndoPreview) => (p.balance!.after > p.now + 0.005 ? 'zaniżona' : p.balance!.after < p.now - 0.005 ? 'zawyżona' : 'różni się od ręcznego stanu')

/** #71: pliki dopisane do innych rachunków – cofnięcie samego powiązania, z podglądem wartości przed potwierdzeniem. */
function ImportLinks() {
  const links = useLive<LinkRow[]>(importLinks, [])
  /** Otwarta karta cofnięcia: `p` – ostatni wyliczony podgląd (plan z odciskiem); `changed` – co zmieniło się względem poprzedniego podglądu. */
  const [ask, setAsk] = useState<{ from: string; to: string; pick: number[]; p?: UndoPreview; changed?: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const seq = useRef(0)
  if (!links?.length) return msg ? <p className="small" role="status">{msg}</p> : null
  const load = async (from: string, to: string, pick: number[], before?: UndoPreview, note?: string) => {
    const n = ++seq.current
    setAsk({ from, to, pick, changed: note ? [note] : undefined })
    const p = await previewUndo(from, to, pick).catch(() => null)
    if (n !== seq.current) return
    if (!p) { setAsk(null); setMsg('⚠ Tego powiązania już nie ma – zostało cofnięte w innej karcie. Nic nie zmieniono.'); return }
    setAsk({ from, to, pick: p.pick, p, changed: note ? [note, ...planDiff(before, p)] : undefined })
  }
  const undo = async (l: LinkRow) => {
    const a = ask
    if (!a?.p) return
    setBusy(true)
    try {
      const r = await undoImportLink(l.from, l.to, a.p.pick, a.p.print)
      setMsg(`✓ Cofnięto dopisanie ${l.fromLabel} do „${l.toLabel}”: usunięto ${r.removed} operacji z pliku${r.opening ? ` i bilans otwarcia utworzony przy dopisaniu (${r.opening})` : ''}.${r.left ? ` Na „${l.toLabel}” zostało ${r.left} operacji o niepewnym pochodzeniu – nadal liczą się na tym rachunku; import tego pliku na osobny rachunek zapyta o nie przed zapisem.` : ''}${a.p.balance && r.left ? ` Wycena rachunku nadal może ${balanceWord(a.p) === 'różni się od ręcznego stanu' ? 'się różnić od ręcznego stanu' : `być ${balanceWord(a.p)}`}: brakujące pozycje stanu przywraca „Utwórz bilans: ${l.toLabel}” w zakładce Portfel.` : ''} Ręczny stan i pozostałe wpisy bez zmian.`)
      setAsk(null)
    } catch (e: any) {
      if (e instanceof UndoPlanChanged && !e.gone) await load(l.from, l.to, a.pick, a.p, 'Dane zmieniły się od wyświetlenia podglądu (np. w innej karcie). Nic nie zmieniono – poniżej nowy podgląd; sprawdź go i zdecyduj jeszcze raz.')
      else { setMsg(`⚠ Nie cofnięto: ${String(e?.message ?? e)}`); setAsk(null) }
    }
    setBusy(false)
  }
  /** #72: bilans otwarcia zamiast cofania – ta sama operacja co „Utwórz bilans” w Portfelu; dopisanie, operacje i korekty zostają. */
  const balance = async (l: LinkRow) => {
    const before = ask?.p
    if (!before?.balance) return
    setBusy(true)
    try {
      const n = await createBalance(l.to, before.balance.print)
      setMsg(n ? `✓ Utworzono bilans otwarcia rachunku „${l.toLabel}” (wpisów: ${n}). Dopisanie ${l.fromLabel}, operacje z pliku i ich korekty bez zmian.` : `Bilans otwarcia rachunku „${l.toLabel}” nie wymagał zmian – nic nie zapisano.`)
      seq.current++; setAsk(null)
    } catch (e: any) {
      if (e instanceof BalanceChanged) await load(l.from, l.to, ask!.pick, before, 'Dane zmieniły się od wyświetlenia podglądu (np. w innej karcie). Bilansu nie utworzono – poniżej nowy podgląd; sprawdź go i zdecyduj jeszcze raz.')
      else { setMsg(`⚠ Nie utworzono bilansu: ${String(e?.message ?? e)}`); seq.current++; setAsk(null) }
    }
    setBusy(false)
  }
  return (
    <details className="small" id="dopisane-pliki">
      <summary>Pliki dopisane do innych rachunków ({links.length})</summary>
      {msg && <p className="small" role="status">{msg}</p>}
      {links.map(l => { const on = ask && ask.from === l.from && ask.to === l.to, p = on ? ask!.p : undefined; return (
        <div key={l.from + '→' + l.to} className="small" data-link={l.from} style={{ marginBottom: 8 }}>
          <p>Rachunek z pliku <b>{l.fromLabel}</b> jest dopisywany do „{l.toLabel}” od {date(l.at.slice(0, 10))}. Operacji dodanych wyłącznie przez ten plik: {l.ops}{l.unsure ? `, o niepewnym pochodzeniu: ${l.unsure}` : ''}.{' '}
            {!on && <button onClick={() => { setMsg(''); void load(l.from, l.to, []) }} disabled={busy}>Cofnij dopisanie…</button>}</p>
          {on && <div className="held">
            {ask!.changed && <div className="small warn" role="alert" data-undo-changed>{ask!.changed.map((c, i) => <p key={i} className="small warn">{c}</p>)}</div>}
            {!p ? <p data-undo-preview>Liczę podgląd…</p> : <>
              {p.balance && <div className="small warn" data-undo-balance>
                <p className="small"><b>Wycena rachunku „{l.toLabel}” {balanceWord(p) === 'różni się od ręcznego stanu' ? '' : 'jest '}{balanceWord(p)}{Math.abs(p.after - p.balance.after) > 0.005 ? ` i samo cofnięcie jej nie ${balanceWord(p) === 'zaniżona' ? 'przywróci' : 'naprawi'}` : ''}.</b> Rachunek ma ręczny stan z {date(p.balance.asOf.slice(0, 10))} i operacje z pliku, ale nie ma bilansu otwarcia, więc {balanceWord(p) === 'zaniżona' ? 'pozycje stanu, których nie ma w historii, nie wchodzą do sumy. Przywraca je' : 'suma liczona z samej historii nie zgadza się z ręcznym stanem. Wyrównuje ją'} <b>„Utwórz bilans”</b> – bez cofania dopisania: operacje z pliku i ich korekty zostają.</p>
                <p className="small">Bilans doda różnicę między ręcznym stanem a historią na dzień stanu (po korektach wpisów):</p>
                <ul>{p.balance.items.map((it, i) => <li key={i}>{it.name}{it.quantity !== undefined && Math.abs(it.quantity - 1) > 1e-9 ? ` × ${qty(it.quantity)}` : ''} – {it.currency === 'PLN' ? zl(it.value) : `${it.value.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${it.currency}`}</li>)}</ul>
                <p className="small" data-undo-balance-preview>Wartość portfela: dziś {zl(p.now)}, po utworzeniu bilansu {zl(p.balance.after)}.</p>
                <p className="small">Jeśli ręczny stan jest już nieaktualny, nie twórz bilansu – „Anuluj” zostawia historię bez zmian. Bilans można też utworzyć później w zakładce Portfel („Utwórz bilans”), także po cofnięciu dopisania.</p>
                <button className="primary" data-undo-balance-go onClick={() => balance(l)} disabled={busy}>Utwórz bilans (bez cofania dopisania)</button>
              </div>}
              <p>Cofnięcie usunie {p.sure.length} {p.sure.length === 1 ? 'operację dodaną' : 'operacji dodanych'} wyłącznie przez ten plik{p.pick.length ? ` oraz ${p.pick.length} ${p.pick.length === 1 ? 'zaznaczoną operację niepewną' : 'zaznaczone operacje niepewne'}` : ''}{p.openingOps ? `, a także bilans otwarcia utworzony przy dopisaniu (wpisów: ${p.openingOps})` : ''}{p.edits ? `, razem z korektami tych operacji (${p.edits})` : ''} i zapomni przypisanie – następny import zapyta ponownie.
                {p.openingOps ? ` Rachunek „${l.toLabel}” wróci do liczenia wprost z ręcznego stanu.` : p.kept ? ` Na „${l.toLabel}” zostaje ${p.kept} innych operacji${p.openingAdjusted ? '; bilans otwarcia zostanie uzgodniony z ręcznym stanem' : ''}.` : ''} Ręczny stan z opisami, pozostałe operacje, ich korekty i inne rachunki nie są zmieniane.</p>
              {p.sure.length > 0 && <details className="small" data-undo-sure><summary>Operacje do usunięcia ({p.sure.length})</summary>{p.sure.map(o => <div key={o.id}>{o.text}</div>)}</details>}
              {p.uncertain.length > 0 && <div className="small" data-undo-unsure>
                <p className="small warn">Operacje o niepewnym pochodzeniu ({p.uncertain.length}): zapis nie potwierdza, że dodał je wyłącznie ten plik (starsze dane albo ten sam wiersz był też w innym pliku). <b>Domyślnie zostają.</b> Zaznacz tylko te, które na pewno pochodzą z cofanego pliku. Niezaznaczone nadal liczą się na „{l.toLabel}” – ponowny import tego pliku na osobny rachunek policzyłby je drugi raz, dlatego aplikacja zapyta o nie przed zapisem.</p>
                {p.uncertain.map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={p.pick.includes(o.id)}
                  onChange={e => void load(l.from, l.to, e.target.checked ? [...p.pick, o.id] : p.pick.filter(x => x !== o.id))} /> {o.text}{o.file ? ` (plik ${o.file})` : ''} – usuń</label>)}
              </div>}
              {p.openingStays > 0 && <p className="small" data-undo-opening-stays>Bilans otwarcia rachunku „{l.toLabel}” (wpisów: {p.openingStays}) zostaje: z zapisu nie wynika, czy powstał przy tym dopisaniu, czy został utworzony ręcznie. {p.openingAdjusted ? 'Zostanie uzgodniony z ręcznym stanem.' : ''} Możesz go usunąć na pulpicie lub w Transakcjach.</p>}
              <p data-undo-preview>Wartość portfela: dziś {zl(p.now)}, po cofnięciu {zl(p.after)}.</p></>}
            <button onClick={() => { seq.current++; setAsk(null) }} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
            <button className={p?.balance ? undefined : 'primary'} onClick={() => undo(l)} disabled={busy || !p}>Cofnij dopisanie</button>
          </div>}
        </div>) })}
    </details>
  )
}

/**
 * Etap 4: lista importów z „Cofnij import”. Cofnięcie usuwa to, co dodał wskazany import; „Cofnij dopisanie” (lista niżej) zostawia
 * import, a zdejmuje samo powiązanie rachunku z pliku z innym rachunkiem.
 */
function ImportJournal() {
  const rows = useLive<JournalRow[]>(importJournal, [])
  const [ask, setAsk] = useState<{ id: string; p?: ImportUndoPreview; changed?: string; keep?: number[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const seq = useRef(0)
  if (!rows?.length) return msg ? <p className="small" role="status">{msg}</p> : null
  const load = async (id: string, changed?: string, keep?: number[]) => {
    const n = ++seq.current
    setAsk(a => ({ id, changed, keep, ...(keep && a?.id === id ? { p: a.p } : {}) }))
    const p = await previewImportUndo(id, keep).catch(() => null)
    if (n !== seq.current) return
    if (!p) { setAsk(null); setMsg('⚠ Tego importu nie da się już cofnąć – został cofnięty w innej karcie. Nic nie zmieniono.'); return }
    setAsk({ id, p, changed, keep })
  }
  const undo = async (r: JournalRow) => {
    const p = ask?.p
    if (!p) return
    setBusy(true)
    try {
      const out = await undoImport(r.id, p.print, ask?.keep)
      setMsg(`✓ Cofnięto import pliku ${r.file}: usunięto ${out.removed} operacji${out.kept ? `, ${out.kept} zostaje, bo jest także w innym imporcie` : ''}. Ręczne korekty usuniętych operacji zostały zapamiętane i wrócą po ponownym imporcie pliku.`)
      setAsk(null)
    } catch (e: any) {
      if (e instanceof ImportUndoChanged && !e.gone) await load(r.id, 'Dane zmieniły się od wyświetlenia podglądu (np. w innej karcie). Nic nie zmieniono – poniżej nowy podgląd; sprawdź go i zdecyduj jeszcze raz.')
      else { setMsg(`⚠ Nie cofnięto: ${String(e?.message ?? e)}`); setAsk(null) }
    }
    setBusy(false)
  }
  return (
    <details className="small" id="dziennik-importow">
      <summary>Ostatnie importy ({rows.length})</summary>
      <p className="small">„Cofnij import” usuwa operacje dodane przez wskazany plik i przywraca to, co zmienił (raport, ceny z raportu, wyceny, rachunek utworzony przez import). Operacje, które zawierał także inny plik, zostają. To co innego niż „Cofnij dopisanie” niżej, które zostawia import, a zdejmuje tylko przypisanie pliku do innego rachunku.</p>
      {msg && <p className="small" role="status">{msg}</p>}
      {rows.map(r => { const on = ask?.id === r.id, p = on ? ask!.p : undefined
        // wybór widać od razu; dopóki nie ma podglądu dla niego, zatwierdzić się nie da
        const shown = p?.check?.filter(x => x.keep).map(x => x.id), kept = on ? ask!.keep ?? shown : undefined
        const stale = !!shown && !!kept && (shown.length !== kept.length || kept.some(x => !shown.includes(x)))
        return (
        <div key={r.id} className="small" data-import={r.id} style={{ marginBottom: 8 }}>
          <p><b>{r.file}</b> · {date(r.at.slice(0, 10))} {new Date(r.at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })} · {r.broker}{r.labels.length ? ` · ${r.labels.join(', ')}` : ''} · dodano {r.added}, już było {r.same}{' '}
            {r.undone ? <span data-import-undone>· cofnięty {date(r.undone.slice(0, 10))}</span>
              : r.canUndo ? !on && <button onClick={() => { setMsg(''); void load(r.id) }} disabled={busy}>Cofnij import…</button>
              : <span data-import-noundo>· bez cofania: {r.noUndo ?? 'stan sprzed importu jest przechowywany tylko dla ostatnich importów'}</span>}</p>
          {on && <div className="held">
            {ask!.changed && <p className="small warn" role="alert" data-import-changed>{ask!.changed}</p>}
            {!p ? <p data-import-preview>Liczę podgląd…</p> : <div data-import-preview>
              <p>Cofnięcie usunie {p.remove} {p.remove === 1 ? 'operację dodaną' : 'operacji dodanych'} przez ten import{p.edited ? `; ${p.edited} z nich ${p.edited === 1 ? 'ma ręczną korektę' : 'ma ręczne korekty'} – korekty zostaną zapamiętane i wrócą po ponownym imporcie pliku` : ''}. Wpisy ręczne, potwierdzone podziały i operacje z innych plików zostają.</p>
              {p.negative.length > 0 && <div className="small warn" role="alert" data-import-negative>
                <p className="small warn"><b>Po cofnięciu ilość spadnie poniżej zera</b> – zostają sprzedaże bez zakupów z tego pliku:</p>
                <ul>{p.negative.map((n, i) => <li key={i}>{symLabel(n.symbol)} na „{n.account}”: {qty(n.quantity)}</li>)}</ul>
              </div>}
              {p.check && <details open data-import-check>
                <summary>Sprawdź operacje przed usunięciem ({p.check.length})</summary>
                <p className="small warn">Ten import pochodzi z wersji, która nie oznaczała ręcznych zmian – poprawiona operacja może wyglądać jak oryginalna. Zaznacz te, które mają zostać.</p>
                <div style={{ maxHeight: 240, overflow: 'auto' }}>{p.check.map(o => <label key={o.id} className="small" style={{ display: 'block' }}>
                  <input type="checkbox" checked={kept!.includes(o.id)} disabled={busy} onChange={ev => void load(r.id, undefined, ev.target.checked ? [...kept!, o.id] : kept!.filter(x => x !== o.id))} /> zostaw: {o.text}{o.suspect ? ' – zmieniona po imporcie' : ''}</label>)}</div>
              </details>}
              {p.restore.length > 0 && <><p className="small">Razem z operacjami:</p><ul data-import-restore>{p.restore.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
              {p.stays.length > 0 && <><p className="small">Zostaje bez zmian:</p><ul data-import-stays>{p.stays.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
              {p.accounts.map(a => <p key={a.key} className="small" data-import-account>„{a.label}”: dziś {a.before}; po cofnięciu {a.after}.</p>)}
              <p data-import-value>Wartość portfela: dziś {zl(p.value.before)}, po cofnięciu {zl(p.value.after)}.</p>
            </div>}
            <button onClick={() => { seq.current++; setAsk(null) }} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
            <button className="primary" data-import-undo onClick={() => undo(r)} disabled={busy || !p || stale}>Cofnij import</button>
          </div>}
        </div>) })}
    </details>
  )
}

/** Co zmieniło się między dwoma podglądami cofnięcia – do pokazania, gdy zatwierdzenie zostało wstrzymane. */
function planDiff(a: UndoPreview | undefined, b: UndoPreview): string[] {
  if (!a) return []
  const out: string[] = []
  const all = (p: UndoPreview) => new Map([...p.sure, ...p.uncertain].map(o => [o.id, o.text]))
  const was = all(a), now = all(b)
  const removal = (p: UndoPreview) => new Set([...p.sure.map(o => o.id), ...p.pick])
  const ra = removal(a), rb = removal(b)
  for (const [id, text] of now) {
    if (!was.has(id)) out.push(`Nowa operacja${rb.has(id) ? ' do usunięcia' : ' o niepewnym pochodzeniu'}: ${text}.`)
    else if (was.get(id) !== text) out.push(`Zmieniona operacja: było „${was.get(id)}”, jest „${text}”.`)
    else if (ra.has(id) !== rb.has(id)) out.push(`${rb.has(id) ? 'Teraz do usunięcia' : 'Już nie do usunięcia'}: ${text}.`)
  }
  for (const [id, text] of was) if (!now.has(id)) out.push(`Operacji już nie ma: ${text}.`)
  if (a.openingOps !== b.openingOps || a.openingStays !== b.openingStays || a.openingAdjusted !== b.openingAdjusted) out.push('Zmienił się bilans otwarcia rachunku docelowego.')
  if (a.edits !== b.edits) out.push('Zmieniły się korekty usuwanych operacji.')
  if (a.kept !== b.kept) out.push(`Liczba pozostałych operacji na rachunku: było ${a.kept}, jest ${b.kept}.`)
  if (Math.abs(a.after - b.after) >= 0.005) out.push(`Wartość po cofnięciu: było ${zl(a.after)}, jest ${zl(b.after)}.`)
  if (!out.length) out.push('Zmieniła się treść zapisanych wierszy objętych planem.')
  return out
}

/** Każde pytanie o rachunek to osobna karta: ponowione pytanie o ten sam plik zaczyna od czystego stanu (bez zablokowanych przycisków i starego wyboru). */
const heldIds = new WeakMap<object, number>()
let heldSeq = 0
const heldId = (h: object) => { let id = heldIds.get(h); if (!id) heldIds.set(h, id = ++heldSeq); return id }

/** #71 (etap C): plik wskazuje rachunek, którego nie ma w aplikacji, a są rachunki dodane ręcznie – użytkownik wybiera cel. Nic nie zapisano. */
function AccountChoiceImport({ h }: { h: import('../importer').ImportNeedsAccount }) {
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  /** Plik bez numeru rachunku (historia zleceń) jest z natury niepełny: resztę stanu (obligacje, gotówka) uzupełnia bilans otwarcia z raportu – za zgodą na tej karcie. */
  const [fill, setFill] = useState(true)
  /** #71 B: wiersze zbieżne z dawnym celem, które użytkownik jawnie uznał za odrębne – domyślnie żaden. */
  const [distinct, setDistinct] = useState<string[]>([])
  /** Rachunek liczony dziś wprost z ręcznego stanu: dopisanie historii wymaga bilansu otwarcia, inaczej reszta stanu wypada z sumy. */
  const reconcilable = (key: string) => h.manual.some(m => m.key === key && m.stateAsOf && !m.hasHistory)
  /** #71: porównanie wycen dla każdego wyboru – liczone przed zapisem na danych tymczasowych. */
  const [preview, setPreview] = useState<Record<string, ChoicePreview | null>>({})
  useEffect(() => {
    let live = true
    const targets = h.manual.filter(m => m.stateAsOf && !m.hasHistory).slice(0, 3).map(m => ({ key: m.key, label: m.label }))
    if (!targets.length) return
    void (async () => {
      for (const u of h.unknown.filter(u => !u.noNumber && !u.conflict && !u.left)) {
        const p = await previewAccountChoice({ key: u.key, broker: u.broker, number: u.number, draft: h.draft.filter(t => t.account === u.key), targets }).catch(() => null)
        if (live) setPreview(prev => ({ ...prev, [u.key]: p }))
      }
    })()
    return () => { live = false }
  }, [h])
  const run = async () => {
    setBusy(true)
    const imp = await import('../importer')
    const accounts = Object.fromEntries(h.unknown.map(u => [u.key, pick[u.key] ?? u.suggest ?? u.key]))
    try {
      // #72: bilans otwarcia zapisuje się razem z operacjami (jedna transakcja) – błąd nie zostawia części importu
      const filled = fill ? h.unknown.filter(u => u.noNumber && h.manual.some(m => m.key === accounts[u.key] && m.stateAsOf)).map(u => accounts[u.key]) : []
      // #71: dopisanie historii do rachunku liczonego dotąd z ręcznego stanu – bilans otwarcia od razu, żeby reszta stanu nie wypadła z sumy
      const linked = fill ? h.unknown.filter(u => !u.noNumber && accounts[u.key] !== u.key && reconcilable(accounts[u.key])).map(u => accounts[u.key]) : []
      const msg = await imp.importFile(h.file, { accounts, distinct, seen: h.seen, existed: h.existed, opening: [...filled, ...linked] })
      importLog.release(h, '✓ ' + msg)
    }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsAccount) { importLog.release(h, `⏸ ${h.file.name}: rachunki zmieniły się od wyświetlenia pytania – wybierz jeszcze raz`); importLog.hold(e); return }
      if (e instanceof imp.ImportNeedsOverlap) { importLog.release(h, `⏸ ${h.file.name}: takie same operacje są już zapisane z pliku ${e.house ? 'domu maklerskiego' : 'CSV'} – zdecyduj, co z nimi zrobić (poniżej)`); importLog.hold(e); return }
      const msg = String(e?.message ?? e)
      const note = await registerNote(imp.recordFileFailure(h.file, msg), false)
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${msg} (${note})`)
    }
  }
  return (
    <div className="held">
      {h.unknown.some(u => u.noNumber)
        ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Historia zleceń PKO nie podaje numeru rachunku – {h.unknown.some(u => u.noTarget) ? 'a w aplikacji nie ma jeszcze rachunku PKO. Najlepiej anuluj i najpierw wczytaj raport PKO z numerem rachunku (wycena na dzień albo raport instrumentów), a potem ten plik. Możesz też zapisać zlecenia na nowym, osobnym rachunku' : 'wskaż, którego rachunku dotyczy'}. Plik ma tylko zlecenia: cena to limit zlecenia (nie cena wykonania), dzień to ważność zlecenia, bez prowizji, wpłat, dywidend i obligacji.</p>
        : h.unknown.some(u => u.appeared) ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Od wyświetlenia poprzedniego pytania rachunek wskazany w pliku powstał w aplikacji (np. po imporcie w innej karcie), więc wcześniejszy wybór nie odpowiada już bieżącej sytuacji. Wybierz jeszcze raz, gdzie zapisać operacje.</p>
        : h.unknown.some(u => u.left) ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Dopisanie tego pliku do innego rachunku zostało cofnięte, ale na innych rachunkach są operacje zbieżne z jego wierszami. Te same wiersze zapisane teraz gdzie indziej policzyłyby się drugi raz – zdecyduj, co z nimi zrobić.</p>
        : h.unknown.every(u => u.conflict) ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Operacje z tego pliku były wcześniej dopisywane do innego rachunku, a rachunek wskazany w pliku też istnieje. Wybierz, gdzie zapisać operacje – inaczej te same operacje mogłyby policzyć się dwa razy.</p>
        : <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Plik zawiera {h.unknown.length === 1 ? 'rachunek, którego' : 'rachunki, których'} nie ma jeszcze w aplikacji. Jeśli to historia rachunku dodanego wcześniej ręcznie, dopisz ją do niego – inaczej ta sama inwestycja policzy się dwa razy.</p>}
      {h.unknown.map(u => { const to = h.manual.find(m => m.key === (pick[u.key] ?? u.suggest)); return (
        <div key={u.key} style={{ marginBottom: 8 }}>
          <label>{u.broker} {u.number} · {u.rows} {u.rows === 1 ? 'wiersz' : u.rows % 10 >= 2 && u.rows % 10 <= 4 && (u.rows % 100 < 12 || u.rows % 100 > 14) ? 'wiersze' : 'wierszy'}{u.symbols.length > 0 && ` · ${u.symbols.slice(0, 5).join(', ')}${u.symbols.length > 5 ? '…' : ''}`}
            <select aria-label={`Rachunek docelowy dla ${u.broker} ${u.number}`} value={pick[u.key] ?? u.suggest ?? u.key} onChange={e => setPick({ ...pick, [u.key]: e.target.value })} disabled={busy}>
              <option value={u.key}>{u.appeared ? `Na rachunku z pliku: ${u.appeared.label}` : u.conflict ? `Osobno na rachunku: ${u.conflict.ownLabel}` : u.noNumber ? 'Nowy, osobny rachunek PKO' : `Nowy, osobny rachunek (${u.broker} ${u.number})`}</option>
              {h.manual.map(m => <option key={m.key} value={m.key}>Dopisz do: {m.label}{m.stateAsOf ? ` (${u.noNumber ? 'stan' : 'stan ręczny'} z ${date(m.stateAsOf)})` : ''}{u.suggest === m.key ? (u.conflict ? ' – tam trafiał dotąd' : ' – pasuje do stanu papierów') : ''}</option>)}
            </select></label>
          {u.conflict && (() => { const c = u.conflict, separate = (pick[u.key] ?? u.suggest ?? u.key) === u.key; return (<div className="small" data-conflict={u.key}>
            <p className="small warn">Ten plik był wcześniej dopisywany do „{c.label}” (operacji: {c.ops}){c.archived ? `, który jest w archiwum od ${date(c.archived)}` : ''}. Rachunek „{c.ownLabel}” ma operacji: {c.own}. {c.overlap.length > 0
              ? `Wierszy pliku zapisanych już na „${c.label}”: ${c.overlap.length}${c.overlap.some(o => o.onBoth) ? ` (z tego ${c.overlap.filter(o => o.onBoth).length} także na „${c.ownLabel}” – możliwe wcześniejsze podwojenie do sprawdzenia)` : ''}.` : `Żaden wiersz pliku nie jest jeszcze zapisany na „${c.label}”.`}
              {c.archived ? ' Aby dopisać resztę do tego samego rachunku, anuluj, przywróć go w Dane i ustawienia › Rachunki › Archiwum i zaimportuj plik ponownie.' : ''}</p>
            {c.overlap.length > 0 && (separate
              ? <><p className="small">Wiersze już zapisane na „{c.label}” <b>nie zostaną dopisane</b> na „{c.ownLabel}”. Zaznacz tylko te, które są odrębnymi operacjami – zostaną zapisane drugi raz. Pominięcie zostanie zapamiętane, więc ponowny import ich nie dopisze.</p>
                {c.overlap.map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={distinct.includes(o.id)} onChange={e => setDistinct(e.target.checked ? [...distinct, o.id] : distinct.filter(x => x !== o.id))} /> wiersz {o.row}: {o.text} – to odrębna operacja</label>)}</>
              : <p className="small">Wiersze już zapisane na „{c.label}” zostaną rozpoznane i nie dopiszą się drugi raz.</p>)}
          </div>) })()}
          {u.appeared && (() => { const a = u.appeared, other = h.manual.find(m => m.key === pick[u.key]); return (<div className="small" data-appeared={u.key}>
            <p className="small warn">Rachunek „{a.label}” istnieje już w aplikacji (operacji: {a.ops}). {a.overlap.length > 0 ? `Wierszy tego pliku zapisanych już na nim: ${a.overlap.length}.` : 'Żaden wiersz tego pliku nie jest jeszcze na nim zapisany.'}</p>
            {a.overlap.length > 0 && other && <><p className="small">Wiersze już zapisane na „{a.label}” <b>nie zostaną dopisane</b> do „{other.label}”. Zaznacz tylko te, które są odrębnymi operacjami – zostaną zapisane drugi raz.</p>
              {a.overlap.map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={distinct.includes(o.id)} onChange={e => setDistinct(e.target.checked ? [...distinct, o.id] : distinct.filter(x => x !== o.id))} /> wiersz {o.row}: {o.text} – to odrębna operacja</label>)}</>}
          </div>) })()}
          {u.left && u.left.length > 1 && <p className="small warn" data-left-many={u.key}>Dopisanie tego pliku cofano z kilku rachunków albo zapis cofnięć pochodzi ze starszej wersji aplikacji – zbieżne operacje znalazłem na {u.left.length} rachunkach. Każdy jest wymieniony osobno.</p>}
          {u.left?.map(c => { const back = (pick[u.key] ?? u.suggest ?? u.key) === c.key; return (<div key={c.key} className="small" data-left={u.key} data-left-on={c.key}>
            <p className="small warn">Na rachunku „{c.label}” zostały operacje zbieżne z {c.overlap.length} {c.overlap.length === 1 ? 'wierszem' : 'wierszami'} tego pliku. Nadal liczą się na „{c.label}”.</p>
            {back ? <p className="small">Wiersze już zapisane na „{c.label}” zostaną rozpoznane i nie dopiszą się drugi raz.</p>
              : <><p className="small">Te wiersze <b>nie zostaną zapisane</b> drugi raz. Zaznacz tylko te, które są odrębnymi operacjami. Jeśli wpisy na „{c.label}” są zbędne, usuń je tam (Transakcje) albo anuluj i cofnij je przed importem.</p>
                {c.overlap.map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={distinct.includes(o.id)} onChange={e => setDistinct(e.target.checked ? [...distinct, o.id] : distinct.filter(x => x !== o.id))} /> wiersz {o.row}: {o.text} – to odrębna operacja</label>)}</>}
          </div>) })}
          {u.lost && <p className="small warn">Ten rachunek z pliku był wcześniej dopisywany do „{u.lost.label}”, {u.lost.archived ? `który jest w archiwum od ${date(u.lost.archived)}` : 'którego już nie ma'}{u.lost.ops > 0 && ` (ma ${u.lost.ops} operacji)`}. Jeśli to ten sam plik, jego operacje już tam są – utworzenie nowego rachunku policzy je drugi raz. {u.lost.archived ? 'Aby dopisać resztę do tego samego rachunku, anuluj, przywróć go w Dane i ustawienia › Rachunki › Archiwum i zaimportuj plik ponownie.' : ''}</p>}
          {u.noNumber && to?.stateAsOf && <label className="small"><input type="checkbox" checked={fill} onChange={e => setFill(e.target.checked)} disabled={busy} /> Po imporcie uzupełnij resztę rachunku z raportu z {date(to.stateAsOf)} (bilans otwarcia: papiery spoza pliku, np. obligacje, i wolne środki). Bez tego wartość rachunku spadnie do samych pozycji z pliku, dopóki nie klikniesz „Utwórz bilans” na pulpicie.</label>}
          {!u.noNumber && preview[u.key] && (() => { const p = preview[u.key]!, chosen = pick[u.key] ?? u.suggest ?? u.key; return (
            <div className="scroll" data-preview={u.key}><table className="t small"><caption className="l small">Wartość portfela po imporcie – porównanie przed zapisem (dziś: {zl(p.now)})</caption>
              <thead><tr><th className="l">Wybór</th><th>Wartość portfela</th><th className="l">Uwagi</th></tr></thead>
              <tbody>
                <tr data-choice="separate" className={chosen === u.key ? 'sel' : undefined}><td className="l">Nowy, osobny rachunek – odrębne inwestycje</td><td className="r">{zl(p.separate)}</td><td className="l">{Math.abs(p.separate - p.now) >= 0.005 ? `${p.separate > p.now ? '+' : '−'}${zl(Math.abs(p.separate - p.now))} względem dziś; jeśli to ta sama inwestycja, policzy się dwa razy` : ''}</td></tr>
                {p.targets.map(t => <tr key={t.key} data-choice={t.key} className={chosen === t.key ? 'sel' : undefined}><td className="l">Dopisz do „{t.label}” z bilansem otwarcia – ta sama inwestycja</td><td className="r">{zl(t.reconciled)}</td>
                  <td className="l">bez bilansu: {zl(t.joined)}, bo {zl(t.excluded)} z ręcznego stanu czasowo wypada z sumy</td></tr>)}
              </tbody></table></div>) })()}
          {!u.noNumber && to?.stateAsOf && !to.hasHistory && <label className="small"><input type="checkbox" checked={fill} onChange={e => setFill(e.target.checked)} disabled={busy} /> Po imporcie utwórz bilans otwarcia dla pozycji ręcznego stanu, których nie ma w pliku (zalecane). Rachunek „{to.label}” jest dziś liczony wprost z ręcznego stanu ({to.positions} poz., {date(to.stateAsOf)}); po dopisaniu historii będzie liczony z operacji, a stan posłuży do kontroli. Bez bilansu pozycje spoza pliku nie wejdą do wartości portfela, dopóki nie klikniesz „Utwórz bilans” na pulpicie. Dopisanie można potem cofnąć w „Pliki dopisane do innych rachunków” – ręczny stan i jego opisy nie są zmieniane.</label>}
        </div>) })}
      <p className="muted">{h.unknown.some(u => u.noNumber) ? 'Ponowny import tych samych zleceń trafi na ten sam rachunek bez pytania; nowy plik zapyta ponownie.' : 'Wybór zostanie zapamiętany: ponowny import tego rachunku trafi w to samo miejsce bez pytania.'}</p>
      <button onClick={() => importLog.release(h, `✗ ${h.file.name}: anulowano, dane bez zmian`)} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
      <button className="primary" onClick={run} disabled={busy}>Zaimportuj</button>
    </div>
  )
}

/** Te same operacje w pliku domu i w pliku CSV (własne mapowanie), w dowolnej kolejności: te same operacje mają inne identyfikatory. Nic nie zapisano. */
function OverlapImport({ h }: { h: import('../importer').ImportNeedsOverlap }) {
  const [busy, setBusy] = useState(false)
  const [distinct, setDistinct] = useState<string[]>([])
  const run = async () => {
    setBusy(true)
    const imp = await import('../importer')
    try { importLog.release(h, '✓ ' + (await imp.importFile(h.file, { ...h.answers, overlap: { print: h.print, distinct } }))) }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsOverlap) { importLog.release(h, `⏸ ${h.file.name}: dane zmieniły się od wyświetlenia pytania – sprawdź listę jeszcze raz`); importLog.hold(e); return }
      if (e instanceof imp.ImportNeedsDecision || e instanceof imp.ImportNeedsAccount) { importLog.release(h, `⏸ ${h.file.name}: dane zmieniły się od wyświetlenia pytania – wybierz jeszcze raz (poniżej)`); importLog.hold(e); return }
      const msg = String(e?.message ?? e)
      const note = await registerNote(imp.recordFileFailure(h.file, msg), false)
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${msg} (${note})`)
    }
  }
  return (
    <div className="held" data-overlap>
      <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Na rachunku <b>„{h.label}”</b> są już operacje wczytane wcześniej z pliku {h.house ? 'domu maklerskiego' : 'CSV'} o tej samej treści (dzień, typ, walor, ilość, kwota lub cena) co {h.rows.length === 1 ? '1 wiersz' : `${h.rows.length} wierszy`} tego pliku. Zapisane drugi raz policzyłyby się podwójnie.</p>
      <p className="small">Te wiersze <b>nie zostaną dopisane</b>. Zaznacz tylko te, które są odrębnymi operacjami. Pominięcie zostanie zapamiętane, więc ponowny import ich nie dopisze.</p>
      {h.rows.slice(0, 200).map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={distinct.includes(o.id)} onChange={e => setDistinct(e.target.checked ? [...distinct, o.id] : distinct.filter(x => x !== o.id))} /> wiersz {o.row}: {o.text} (zapisana: {o.stored}{o.account ? `, rachunek „${o.account}”` : ''}) – to odrębna operacja</label>)}
      {h.rows.length > 200 && <p className="small muted">…i {h.rows.length - 200} kolejnych wierszy – zostaną pominięte jako już zapisane.</p>}
      <button onClick={() => importLog.release(h, `✗ ${h.file.name}: anulowano, dane bez zmian`)} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
      <button className="primary" onClick={run} disabled={busy}>Zaimportuj bez zbieżnych</button>
    </div>
  )
}

/** Import, który mógłby usunąć dotychczasową historię (audyt #8): nic nie zapisano, decyduje użytkownik. */
function HeldImport({ h }: { h: import('../importer').ImportNeedsDecision }) {
  const r = h.risk
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const force = async () => {
    setBusy(true)
    const imp = await import('../importer')
    try { importLog.release(h, '✓ ' + (await imp.importFile(h.file, { force: h.consent, layout: h.layout, remember: h.remember }))) }
    catch (e: any) {
      // zakres zmienił się od wyświetlenia ostrzeżenia: zgoda nieważna, pokaż nowe ostrzeżenie
      if (e instanceof imp.ImportNeedsDecision) { importLog.release(h, `⏸ ${h.file.name}: zakres zastąpienia się zmienił – sprawdź ostrzeżenie jeszcze raz`); importLog.hold(e); return }
      if (e instanceof imp.ImportNeedsOverlap) { importLog.release(h, `⏸ ${h.file.name}: takie same operacje są już zapisane z pliku ${e.house ? 'domu maklerskiego' : 'CSV'} – zdecyduj, co z nimi zrobić (poniżej)`); importLog.hold(e); return }
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${String(e?.message ?? e)}`) }
  }
  return (
    <div className="held">
      <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Zastąpienie mogłoby usunąć dotychczasową historię rachunku <b>{h.label}</b>.</p>
      <ul>
        <li>Zagrożone: {r.oldCount} operacji z poprzedniej wersji aplikacji{r.rawCount ? ` i ${r.rawCount} wierszy danych źródłowych` : ''}{r.oldRange && `, z okresu ${r.oldRange[0]} – ${r.oldRange[1]}`}.</li>
        <li>Plik: {r.fileRange ? `${r.fileRange[0]} – ${r.fileRange[1]}` : 'brak operacji'}.</li>
        {h.read && <li data-read>Odczyt pliku, którego dotyczy zgoda: rachunek {h.read.number}, waluta <b>{h.read.currency}</b>, {h.read.count} operacji z arkusza „{h.read.sheet}”. Zmiana waluty, kolumn albo treści pliku wymaga nowego potwierdzenia.</li>}
        {r.reasons.map((x, i) => <li key={i}>Wątpliwość: {x}.</li>)}
        {r.ambiguous > 0 && <li>Niejednoznaczne: {r.ambiguous} dotychczasowych wpisów nie ma dokładnego odpowiednika w pliku, ale suma z dnia się zgadza (możliwe inne pogrupowanie częściowych transakcji).</li>}
      </ul>
      {!!r.manual?.length && <details open data-manual><summary>Wpisy z Twoimi poprawkami ({r.manual.length})</summary>
        {r.manual.slice(0, 50).map((u, i) => <div key={i}>{u.date} {TX_PL[u.type as TxType] ?? u.type} {symLabel(u.symbol)}{u.note ? ` – ${u.note}` : ''}</div>)}</details>}
      {r.uncovered.length > 0 && <details><summary>Brakujące w pliku wpisy ({r.uncovered.length})</summary>
        {r.uncovered.slice(0, 50).map((u, i) => <div key={i}>{u.date} {TX_PL[u.type as TxType] ?? u.type} {symLabel(u.symbol)}{u.quantity !== undefined ? ` × ${u.quantity}` : ` ${zl(u.amount!)}`}</div>)}</details>}
      <p className="muted">Najbezpieczniej: anuluj i wybierz pełny eksport historii z XTB (od założenia rachunku). Przed wymuszeniem zrób kopię – to droga powrotu.</p>
      <button onClick={() => importLog.release(h, `✗ ${h.file.name}: anulowano, dane bez zmian`)} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
      <button onClick={async () => downloadBackup('portfel_przed_importem')}>Eksportuj kopię danych</button>{' '}
      {!sure ? <button className="danger" onClick={() => setSure(true)} disabled={busy}>Zastąp mimo to…</button>
        : <button className="danger" onClick={force} disabled={busy}>Tak, usuń {r.oldCount} starych operacji i zaimportuj plik</button>}
    </div>
  )
}

type Staged = { file: File; label?: string; ok?: boolean }

/** Wybór plików → lista z rozpoznanym formatem → import dopiero po kliknięciu „Zaimportuj”. */
export function ImportBox() {
  const { busy } = useImportLog()
  const [staged, setStaged] = useState<Staged[]>([])
  const onFiles = async (input: HTMLInputElement) => {
    const picked = Array.from(input.files ?? [])
    input.value = ''  // ten sam plik można wybrać ponownie
    const fresh = picked.filter(f => !staged.some(s => s.file.name === f.name && s.file.size === f.size))
    if (!fresh.length) return
    setStaged(prev => [...prev, ...fresh.map(file => ({ file }))])
    let imp: typeof import('../importer')
    try { imp = await import('../importer') } catch { return }
    for (const f of fresh) {
      const d = await imp.describeFile(f)
      setStaged(prev => prev.map(s => s.file === f ? { ...s, ...d } : s))
    }
  }
  const run = async () => {
    const files = staged.map(s => s.file)
    setStaged([])
    await importFiles(files)
  }
  const bad = staged.filter(s => s.ok === false).length
  return (
    <div className="card">
      <h3>Import plików</h3>
      <label className="drop">
        <input type="file" multiple accept=".xlsx,.pdf,.csv" disabled={busy} onChange={e => onFiles(e.target)} />
        Wybierz pliki: XTB (.xlsx), mBank eMakler (.csv, .pdf), PKO Supermakler (.pdf, historia zleceń .csv), inne (.csv wg szablonu)
      </label>
      {staged.length > 0 && <div className="staged">
        {staged.map(s => (
          <div key={s.file.name + s.file.size} className="row small">
            <span><b>{s.file.name}</b><br /><span className={s.ok === false ? 'warn' : 'muted'}>{s.label ?? 'rozpoznaję…'}</span></span>
            <button aria-label={`Usuń ${s.file.name} z listy`} onClick={() => setStaged(staged.filter(x => x !== s))}>✕</button>
          </div>))}
        {bad > 0 && <p className="small warn">{bad} {bad === 1 ? 'plik nie zostanie rozpoznany' : 'pliki nie zostaną rozpoznane'} – trafią do rejestru „Do poprawy” jako niezaimportowane.</p>}
        <div className="row">
          <button onClick={() => setStaged([])} disabled={busy}>Wyczyść</button>
          <button className="primary" onClick={run} disabled={busy || staged.some(s => s.label === undefined)}>Zaimportuj ({staged.length})</button>
        </div>
      </div>}
      <ImportJournal />
      <ImportLinks />
      <details className="small">
        <summary>Skąd wziąć pliki?</summary>
        <p><b>XTB:</b> xStation → Moje konto → Historia → Eksport do Excel (każdy rachunek osobno, najdłuższy okres).</p>
        <p><b>mBank eMakler:</b> Historia → Historia transakcji oraz Historia finansowa → eksport CSV (rok po roku). Opcjonalnie Portfel → Drukuj (PDF) do sprawdzenia stanu.</p>
        <p><b>PKO BP Supermakler:</b> Wycena na dzień (PDF) – pozycje; Raport wyceny portfela (PDF) – wartość dzień po dniu.</p>
        <p><b>Dowolny broker:</b> CSV według szablonu. <a href="#" onClick={e => { e.preventDefault(); download('szablon_transakcji.csv', '\ufeff' + TEMPLATE, 'text/csv') }}>Pobierz szablon</a></p>
        <p id="regula-czasu"><b>Daty w CSV według szablonu</b> są czytane jako czas polski, niezależnie od strefy czasowej urządzenia; data bez godziny oznacza południe. Dzień i rok operacji (a z nim kurs NBP i rok podatkowy) są więc takie same na każdym urządzeniu. Operacje zaimportowane wcześniej nie są przesuwane; jeśli plik wraca z inną godziną tej samej operacji, aplikacja nie dopisze jej drugi raz bez Twojej decyzji (rejestr importu).</p>
        <p>Raporty PDF zawierają dane osobowe – aplikacja odczytuje z nich tylko numer rachunku, daty i kwoty, i niczego nie wysyła.</p>
      </details>
    </div>
  )
}
