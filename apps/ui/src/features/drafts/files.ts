/**
 * What you typed in a file (the panel's Files) and didn't save, kept per file: it is there
 * again when the file is opened after a chat switch, a closed tab, a restart or a crash, on top
 * of the file as it was then (`mtime`), so a file changed meanwhile is still asked about.
 *
 * Each file has its own entry in the window's storage, `yolren.files.draft:<file>`: a file can
 * be hundreds of kilobytes, and keeping one must not write the others again. What the storage
 * has no room for is kept as long as the window lives.
 */
import { isInside } from '../../paths'
import { WINDOWS } from '../../system'

export type FileDraft = { path: string; text: string; mtime?: number; at: number }

const PREFIX = 'yolren.files.draft:'
/** The room in the storage that unsaved files take at most, in characters: the rest is for what
    else the window keeps there (about five million in all). */
const ROOM = 2_000_000

/** Those that didn't fit in the storage. */
const unstored = new Map<string, FileDraft>()

/** One file, however its path is written. */
const keyOf = (path: string) => (WINDOWS ? path.toLowerCase() : path).replace(/[\\/]+/g, '/')

function read(key: string): FileDraft | null {
  const held = unstored.get(key)
  if (held) return held
  try {
    const { path, text, mtime, at } = (JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null') ??
      {}) as Record<string, unknown>
    if (typeof path !== 'string' || typeof text !== 'string' || typeof at !== 'number') return null
    return { path, text, at, ...(typeof mtime === 'number' ? { mtime } : {}) }
  } catch {
    return null
  }
}

function drop(key: string) {
  unstored.delete(key)
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // Storage off: there was nothing in it.
  }
}

const stored = () => {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length))
  } catch {
    return []
  }
}

/** Every unsaved file, the last one typed in first. */
const all = () =>
  [...new Set([...unstored.keys(), ...stored()])]
    .map((key) => ({ key, draft: read(key) }))
    .filter((one): one is { key: string; draft: FileDraft } => one.draft !== null)
    .sort((a, b) => b.draft.at - a.draft.at)

function store(key: string, draft: FileDraft) {
  drop(key)
  const text = JSON.stringify(draft)
  if (text.length > ROOM) return void unstored.set(key, draft)
  // The oldest give way in the storage; this window still holds them.
  const older = all().filter((one) => !unstored.has(one.key))
  let taken = older.reduce((sum, { draft: one }) => sum + one.text.length, text.length)
  while (taken <= ROOM || older.length > 0) {
    if (taken <= ROOM) {
      try {
        localStorage.setItem(PREFIX + key, text)
        return
      } catch {
        // Full, or off.
      }
    }
    const oldest = older.pop()
    if (!oldest) break
    drop(oldest.key)
    unstored.set(oldest.key, oldest.draft)
    taken -= oldest.draft.text.length
  }
  unstored.set(key, draft)
}

export const fileDraft = (path: string): FileDraft | null => read(keyOf(path))

export function keepFileDraft(path: string, text: string, mtime: number | undefined) {
  const key = keyOf(path)
  const was = read(key)
  if (was?.text === text && was.mtime === mtime) return
  store(key, { path, text, at: Date.now(), ...(mtime === undefined ? {} : { mtime }) })
}

export const forgetFileDraft = (path: string) => drop(keyOf(path))

/** A file was written with `text`: that is unsaved no more, and what was typed after it goes on
    from the file as it is now. */
export function savedFileDraft(path: string, text: string, mtime: number | undefined) {
  const draft = fileDraft(path)
  if (!draft) return
  if (draft.text === text) forgetFileDraft(path)
  else keepFileDraft(path, draft.text, mtime)
}

/** The unsaved files in a folder, the last one typed in first. */
export const fileDraftsIn = (folder: string): string[] =>
  all()
    .map((one) => one.draft.path)
    .filter((path) => isInside(path, folder))

/** A file or folder has another name now: what is unsaved in it goes along. */
export function moveFileDrafts(from: string, to: string) {
  for (const { key, draft } of all()) {
    if (!isInside(draft.path, from)) continue
    drop(key)
    const path = to + draft.path.slice(from.length)
    store(keyOf(path), { ...draft, path })
  }
}

export function forgetFileDraftsIn(path: string) {
  for (const { key, draft } of all()) if (isInside(draft.path, path)) drop(key)
}
