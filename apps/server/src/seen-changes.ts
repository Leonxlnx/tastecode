/**
 * What the user has looked at of a chat's changed files (Changes: New, and "since you looked").
 *
 * A file is seen while its content is the one the user saw. Its content, not its diff: a commit
 * moves the diff and changes nothing the agent wrote, and what differs from the seen content is
 * exactly what is new since. The content is named by git's own blob id of the file's bytes, worked
 * out here, so no git process is asked. A file that stands as it did before the chat began is seen
 * too: a folder that was already changed doesn't list its old changes as new.
 *
 * Bounded: per chat the newest `MAX_FILES` files, and their text only when small (`TEXT_MAX`) and
 * for `TEXT_TOTAL` in all; a file without its text shows its whole diff again. The rows go with
 * their chat. What a mark replaced is held here for a while (`UNDOS`), so that taking it back
 * loses nothing.
 */
import { createHash, randomUUID } from 'node:crypto'
import { open, lstat, readlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { deflateRaw, inflateRawSync } from 'node:zlib'
import type { SeenChange } from '@harness/contracts'
import { staysOnThisComputer } from '@harness/proc/network-links'
import { throughLink } from './diff-review.js'
import { linePatch } from './line-patch.js'
import type { DatabaseSync } from './sqlite.js'

/** Files a chat keeps as seen: as many as one `thread.markChanges` may name. */
const MAX_FILES = 5000
/** The largest file (bytes) whose seen text is kept. */
const TEXT_MAX = 256 * 1024
/** Seen text a chat keeps in all, compressed. */
const TEXT_TOTAL = 1024 * 1024
/** Marks that can still be taken back, over all chats. */
const UNDOS = 8
/** A larger file is named by its size and time instead of its bytes. */
const NAMED_MAX = 8 * 1024 * 1024
/** Files read at once. */
const AT_ONCE = 8
/** Names kept by a file's size and times, so an unchanged file isn't read again. */
const KNOWN_MAX = 5000
/** A file changed this recently could change once more within the same time stamp. */
const SETTLED_MS = 2000

export const SEEN_CHANGES_TABLE = `CREATE TABLE IF NOT EXISTS seen_changes (
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  content_id TEXT NOT NULL,
  seen_at    INTEGER NOT NULL,
  text       BLOB,
  PRIMARY KEY (thread_id, path)
);`

const deflated = promisify(deflateRaw)

/** `id` is '' for a file the user wants as new again. */
type Seen = { id: string; since: boolean }
/** `text`: what it says, compressed, where that is kept. */
type SeenNow = { path: string; id: string; text?: Uint8Array | undefined }
type Row = { content_id: string; seen_at: number; text: Uint8Array | null }
/** What stood where a mark wrote `id`. */
type Replaced = { path: string; id: string; was: Row | undefined }

export class SeenChangeTable {
  readonly #db: DatabaseSync
  /** What the last marks replaced, oldest first. */
  readonly #undos = new Map<string, { threadId: string; replaced: Replaced[] }>()

  constructor(db: DatabaseSync) {
    this.#db = db
  }

  /** The chat's seen files, by path. */
  read(threadId: string): Map<string, Seen> {
    const rows = this.#db
      .prepare(
        `SELECT path, content_id, text IS NOT NULL AS since FROM seen_changes WHERE thread_id = ?`,
      )
      .all(threadId) as { path: string; content_id: string; since: number }[]
    return new Map(rows.map((row) => [row.path, { id: row.content_id, since: row.since === 1 }]))
  }

  /** What a file was when it was seen, when that is kept. */
  text(threadId: string, file: string): string | undefined {
    const row = this.#db
      .prepare(`SELECT text FROM seen_changes WHERE thread_id = ? AND path = ?`)
      .get(threadId, file) as { text: Uint8Array | null } | undefined
    return row?.text ? inflateRawSync(row.text).toString('utf8') : undefined
  }

  /** Notes these files; answers what takes that back (`undo`). */
  mark(threadId: string, seen: readonly SeenNow[], unseen: readonly string[], at: number): string {
    const all: SeenNow[] = [...unseen.map((file) => ({ path: file, id: '' })), ...seen]
    const replaced = this.#change(threadId, () => {
      const read = this.#db.prepare(
        `SELECT content_id, seen_at, text FROM seen_changes WHERE thread_id = ? AND path = ?`,
      )
      const put = this.#writer(threadId)
      return all.map((one): Replaced => {
        const was = read.get(threadId, one.path) as Row | undefined
        put(one.path, { content_id: one.id, seen_at: at, text: one.text ?? null })
        return { path: one.path, id: one.id, was }
      })
    })
    const undo = randomUUID()
    this.#undos.set(undo, { threadId, replaced })
    if (this.#undos.size > UNDOS) this.#undos.delete(this.#undos.keys().next().value!)
    return undo
  }

  /**
   * Puts back what one mark replaced, once; a file marked with other content since stays as it
   * is. False, with nothing changed, when that mark isn't known (any more).
   */
  undo(threadId: string, undo: string): boolean {
    const known = this.#undos.get(undo)
    if (known?.threadId !== threadId) return false
    this.#undos.delete(undo)
    const now = this.read(threadId)
    this.#change(threadId, () => {
      const drop = this.#db.prepare(`DELETE FROM seen_changes WHERE thread_id = ? AND path = ?`)
      const put = this.#writer(threadId)
      for (const { path: file, id, was } of known.replaced) {
        if (now.get(file)?.id !== id) continue
        if (was) put(file, was)
        else drop.run(threadId, file)
      }
    })
    return true
  }

  #writer(threadId: string) {
    const put = this.#db.prepare(
      `INSERT INTO seen_changes (thread_id, path, content_id, seen_at, text) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (thread_id, path) DO UPDATE SET
         content_id = excluded.content_id, seen_at = excluded.seen_at, text = excluded.text`,
    )
    return (file: string, row: Row) =>
      void put.run(threadId, file, row.content_id, row.seen_at, row.text)
  }

  /** Runs `work` on a chat's rows as one change, and holds them to what a chat keeps. */
  #change<T>(threadId: string, work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const done = work()
      this.#db
        .prepare(
          `DELETE FROM seen_changes WHERE thread_id = ? AND rowid NOT IN (
             SELECT rowid FROM seen_changes WHERE thread_id = ?
             ORDER BY seen_at DESC, rowid DESC LIMIT ${MAX_FILES})`,
        )
        .run(threadId, threadId)
      this.#db
        .prepare(
          `UPDATE seen_changes SET text = NULL WHERE rowid IN (
             SELECT rowid FROM (
               SELECT rowid, SUM(LENGTH(text)) OVER (ORDER BY seen_at DESC, rowid DESC) AS kept
               FROM seen_changes WHERE thread_id = ? AND text IS NOT NULL)
             WHERE kept > ${TEXT_TOTAL})`,
        )
        .run(threadId)
      this.#db.exec('COMMIT')
      return done
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }
}

/** A file as it is now: its content's name, and when it last changed (none: it's gone). */
type Now = { id: string; changedAt?: number }

const known = new Map<string, { stamp: string; id: string }>()

/** git's name for these bytes (`git hash-object --no-filters`). */
const blobId = (bytes: Uint8Array) =>
  createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

/** A file's bytes; null when it isn't there or is larger than `most`. */
async function readUpTo(file: string, most: number): Promise<Buffer | null> {
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    return size > most ? null : await handle.readFile()
  } finally {
    await handle.close()
  }
}

/** Where a changed file is; undefined outside the checkout. */
function placeOf(root: string, file: string): string | undefined {
  const place = path.resolve(root, file)
  const inside = path.relative(root, place)
  return inside === '' || inside.startsWith('..') || path.isAbsolute(inside) ? undefined : place
}

/** Names what a file holds now. Nothing is read through a link, or outside the checkout. */
async function nameOf(root: string, file: string): Promise<Now> {
  const place = placeOf(root, file)
  if (!place) return { id: 'outside' }
  if (await throughLink(root, place).catch(() => true)) {
    // Its folders may be the link, and one that leads to another computer is not looked up.
    const target = await staysOnThisComputer(path.dirname(place), root)
      .then((stays) => (stays ? readlink(place) : ''))
      .catch(() => '')
    return { id: `link:${blobId(Buffer.from(target))}` }
  }
  const stat = await lstat(place, { bigint: true }).catch(() => null)
  if (!stat) return { id: 'gone' }
  // The later of the two: a copy can carry its source's time.
  const changedAt = Number(stat.mtimeMs > stat.ctimeMs ? stat.mtimeMs : stat.ctimeMs)
  if (!stat.isFile()) return { id: 'folder', changedAt }
  const stamp = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
  if (stat.size > BigInt(NAMED_MAX)) return { id: `large:${stamp}`, changedAt }
  const kept = known.get(place)
  if (kept?.stamp === stamp) return { id: kept.id, changedAt }
  const bytes = await readUpTo(place, NAMED_MAX)
  if (!bytes) return { id: 'gone' }
  const id = blobId(bytes)
  known.delete(place)
  if (Date.now() - changedAt > SETTLED_MS) {
    known.set(place, { stamp, id })
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!)
  }
  return { id, changedAt }
}

/** A file's text with its name; undefined for one that has none (gone, binary, too large). */
async function textOf(
  root: string,
  file: string,
): Promise<{ id: string; text: string } | undefined> {
  const place = placeOf(root, file)
  if (!place || (await throughLink(root, place).catch(() => true))) return undefined
  const bytes = await readUpTo(place, TEXT_MAX)
  if (!bytes || bytes.subarray(0, 8000).includes(0)) return undefined
  return { id: blobId(bytes), text: bytes.toString('utf8') }
}

/** `work` for each, a few at a time, answers in order. */
async function each<T, R>(all: readonly T[], work: (one: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let at = 0; at < all.length; at += AT_ONCE)
    out.push(...(await Promise.all(all.slice(at, at + AT_ONCE).map(work))))
  return out
}

/** How each changed file stands to what the user saw. `since`: when the chat began. */
export async function readSeen(
  root: string,
  threadId: string,
  paths: readonly string[],
  since: number,
  table: SeenChangeTable,
): Promise<SeenChange[]> {
  const now = await each(paths, (file) => nameOf(root, file))
  // Read after the files, so a mark made meanwhile counts.
  const seen = table.read(threadId)
  return paths.map((file, at) => {
    const { id, changedAt } = now[at]!
    const was = seen.get(file)
    if (!was?.id) {
      const older = !was && changedAt !== undefined && changedAt < since
      return { path: file, id, state: older ? 'seen' : 'new' }
    }
    if (was.id === id) return { path: file, id, state: 'seen' }
    const tellable = was.since && /^[0-9a-f]{40}$/.test(id)
    return { path: file, id, state: 'again', ...(tellable ? { since: true } : {}) }
  })
}

/**
 * The texts these files hold, compressed, by path: of the ones changed last (they are the likeliest
 * to change again) as many as a chat keeps. No more are read than that, and each few give way to
 * the server's other work.
 */
async function textsOf(root: string, files: readonly (SeenNow & Now)[]) {
  const texts = new Map<string, Uint8Array>()
  const latest = [...files].sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0))
  let kept = 0
  for (let at = 0; at < latest.length; at += AT_ONCE) {
    const few = await each(latest.slice(at, at + AT_ONCE), async (one) => {
      const text = await textOf(root, one.path)
      return text?.id === one.id ? await deflated(text.text) : undefined
    })
    for (const [i, text] of few.entries()) {
      if (!text) continue
      kept += text.length
      if (kept > TEXT_TOTAL) return texts
      texts.set(latest[at + i]!.path, text)
    }
  }
  return texts
}

/** Notes these files as seen, each only while it still holds what the user saw; answers what
    takes that back. */
export async function markSeen(
  root: string,
  threadId: string,
  seen: readonly { path: string; id: string }[],
  unseen: readonly string[],
  table: SeenChangeTable,
): Promise<string> {
  const now = await each(seen, async ({ path: file }) => ({
    path: file,
    ...(await nameOf(root, file)),
  }))
  const same = now.filter((one, at) => one.id === seen[at]!.id)
  const texts = await textsOf(root, same)
  return table.mark(
    threadId,
    same.map(({ path: file, id }) => ({ path: file, id, text: texts.get(file) })),
    unseen,
    Date.now(),
  )
}

/** What is new in a file since the user looked at it; null when that can't be told. */
export async function seenPatch(
  root: string,
  threadId: string,
  file: string,
  table: SeenChangeTable,
): Promise<string | null> {
  const was = table.text(threadId, file)
  const now = was === undefined ? undefined : await textOf(root, file)
  return was === undefined || !now ? null : linePatch(was, now.text)
}
