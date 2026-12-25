/** Spis walorów w bazie: jeden klucz w `meta`. Dopisuje go tylko wspólny zapis importu (przez dziennik), zdejmuje cofnięcie. */
import { db, getMeta, setMeta } from '../db'
import { INSTRUMENTS_KEY, instrumentFacts, type Instruments } from '../core/instruments'

export const readRegistry = () => getMeta<Instruments>(INSTRUMENTS_KEY, {})
/** Pusty spis nie zostawia klucza – dane po cofnięciu są takie jak przed importem. */
export const writeRegistry = async (reg: Instruments) => { if (Object.keys(reg).length) await setMeta(INSTRUMENTS_KEY, reg); else await db.meta.delete(INSTRUMENTS_KEY) }

/** Wszystko, co wiadomo o walorach: spis i zapisane dane. */
export const readInstruments = async () => db.transaction('r', [db.tx, db.snapshots, db.meta], async () =>
  instrumentFacts(await readRegistry(), await db.tx.toArray(), await db.snapshots.toArray()))
