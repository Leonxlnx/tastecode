/**
 * Which files a reply names are in the chat's folder. Asked only for a reply that has settled
 * (never per streamed piece), all of a moment's names at once, and kept:
 *
 * 1. The folder's file list (the host's `fs.files`: what git tracks and doesn't ignore, as
 *    Go to file reads it), read once per folder; read again only for a name it doesn't have,
 *    once it's older than `LIST_MS` or a reply has settled since (the agent may have made the
 *    file: `staleFiles`). A bare name (`Markdown.tsx`) or a path's tail (`chat/Markdown.tsx`)
 *    is the file when the folder has exactly one that ends so.
 * 2. A name the list doesn't have (ignored by git, past the list's cap) is looked up folder by
 *    folder from the top (`fs.list`, each folder read once a while).
 *
 * Nothing outside the folder is read: every name goes through `insideRoot` first.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { listAllFiles, listFolder } from '../../host'
import { joinPath } from '../../paths'
import { insideRoot } from './refs'

/** How long a folder's file list is trusted for a name it doesn't have. */
const LIST_MS = 30_000
/** How long a folder's entries are trusted. */
const FOLDER_MS = 10_000
/** How long "not there" is trusted before a name mounted again is looked up again. */
const MISSING_MS = 15_000
/** Folders read by the walk per batch, at most. */
const WALKS = 40

/** Windows' and macOS' file systems don't tell `A.ts` from `a.ts`. */
const caseless = () => {
  const platform = window.yolren?.platform
  return platform
    ? platform === 'win32' || platform === 'darwin'
    : /Mac|Win/.test(navigator.platform)
}

type List = {
  files: Set<string>
  /** Lower-cased path to the folder's spelling (caseless systems only). */
  folded: Map<string, string>
  /** A file's name (lower-cased where caseless) to the paths that end in it. */
  named: Map<string, string[]>
  /** The folders the listed files are in (lower-cased where caseless) to their spelling. */
  dirs: Map<string, string>
}

const lists = new Map<string, Promise<List>>()
/** When a folder's list was read; gone once a reply has settled since (`staleFiles`). */
const listedAt = new Map<string, number>()
const folders = new Map<string, { at: number; entries: Promise<Map<string, boolean> | null> }>()

/** A name's answer: the file's path in the folder (a folder's ends in `/`), or null (not there). */
const found = new Map<string, { file: string | null; at: number }>()
const waiting = new Map<string, Set<string>>()
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

const keyOf = (root: string, path: string) => `${root}\0${path}`

function readList(root: string): Promise<List> {
  const fold = caseless()
  const made = listAllFiles(root)
    .catch(() => ({ files: [] as string[] }))
    .then(({ files }) => {
      const list: List = {
        files: new Set(files),
        folded: new Map(),
        named: new Map(),
        dirs: new Map(),
      }
      for (const file of files) {
        if (fold) list.folded.set(file.toLowerCase(), file)
        for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) {
          const dir = file.slice(0, cut)
          const by = fold ? dir.toLowerCase() : dir
          if (list.dirs.has(by)) break
          list.dirs.set(by, dir)
        }
        const name = file.slice(file.lastIndexOf('/') + 1)
        const by = fold ? name.toLowerCase() : name
        const all = list.named.get(by)
        if (all) all.push(file)
        else list.named.set(by, [file])
      }
      return list
    })
  lists.set(root, made)
  listedAt.set(root, Date.now())
  return made
}

const fresh = (root: string) => Date.now() - (listedAt.get(root) ?? 0) < LIST_MS

/** The file a folder-relative path is in the list as, by its spelling or its tail. */
function inList(list: List, path: string, fold: boolean): string | null {
  const exact = list.files.has(path) ? path : fold ? list.folded.get(path.toLowerCase()) : undefined
  if (exact) return exact
  const name = path.slice(path.lastIndexOf('/') + 1)
  const tail = `/${fold ? path.toLowerCase() : path}`
  const ends = (list.named.get(fold ? name.toLowerCase() : name) ?? []).filter((one) =>
    (fold ? one.toLowerCase() : one).endsWith(tail),
  )
  if (ends.length === 1) return ends[0]!
  // A folder the listed files are in, by its whole path only: `docs/` (a folder's answer ends in /).
  const dir = list.dirs.get(fold ? path.toLowerCase() : path)
  return dir ? `${dir}/` : null
}

function entriesOf(dir: string, root: string, budget: { left: number }) {
  const kept = folders.get(dir)
  if (kept && Date.now() - kept.at < FOLDER_MS) return kept.entries
  if (budget.left <= 0) return Promise.resolve(null)
  budget.left--
  const entries = listFolder(dir, root)
    .then(({ entries: all, error }) =>
      error ? null : new Map(all.map((one) => [one.name, one.dir] as const)),
    )
    .catch(() => null)
  folders.set(dir, { at: Date.now(), entries })
  return entries
}

/** The file a folder-relative path names on disk, folder by folder from the top. */
async function onDisk(
  root: string,
  path: string,
  fold: boolean,
  budget: { left: number },
): Promise<string | null> {
  const parts = path.split('/')
  const spelled: string[] = []
  let dir = root
  for (const [i, part] of parts.entries()) {
    const entries = await entriesOf(dir, root, budget)
    if (!entries) return null
    let name: string | undefined = entries.has(part) ? part : undefined
    if (name === undefined && fold)
      name = [...entries.keys()].find((one) => one.toLowerCase() === part.toLowerCase())
    if (name === undefined) return null
    const isDir = entries.get(name)!
    spelled.push(name)
    if (i === parts.length - 1) return spelled.join('/') + (isDir ? '/' : '')
    if (!isDir) return null
    dir = joinPath(dir, name)
  }
  return null
}

/** Where in the folder a name, as written, can be: none when it's outside it; a diff's a/
    and b/ come off when the folder has no such folder. */
function placesOf(root: string, written: string, fold: boolean) {
  const path = insideRoot(written, root, fold)
  if (!path) return []
  return /^[ab]\/./.test(path) ? [path, path.slice(2)] : [path]
}

function inListAt(list: List, places: string[], fold: boolean) {
  for (const one of places) {
    const hit = inList(list, one, fold)
    if (hit) return hit
  }
  return null
}

function tell() {
  for (const listener of listeners) listener()
}

async function settle(root: string, names: string[]) {
  const fold = caseless()
  const places = names.map((name) => placesOf(root, name, fold))
  let list = await (lists.get(root) ?? readList(root))
  let answers = places.map((all) => inListAt(list, all, fold))
  // A name the list doesn't have: the list once more, if it's old or a reply settled since.
  if (!fresh(root) && answers.some((one, i) => one === null && places[i]!.length > 0)) {
    list = await readList(root)
    answers = places.map((all, i) => answers[i] ?? inListAt(list, all, fold))
  }
  const budget = { left: WALKS }
  const files = await Promise.all(
    places.map(async (all, i) => {
      if (answers[i]) return answers[i]
      for (const one of all) {
        const hit = await onDisk(root, one, fold, budget)
        if (hit) return hit
      }
      return null
    }),
  )
  const at = Date.now()
  names.forEach((name, i) => found.set(keyOf(root, name), { file: files[i]!, at }))
  tell()
}

function flush() {
  timer = undefined
  const all = [...waiting]
  waiting.clear()
  for (const [root, names] of all) void settle(root, [...names])
}

/** Asks for a name to be looked up (with the others asked this moment). */
export function askFile(root: string, written: string) {
  const known = found.get(keyOf(root, written))
  if (known && (known.file !== null || Date.now() - known.at < MISSING_MS)) return
  let names = waiting.get(root)
  if (!names) waiting.set(root, (names = new Set()))
  names.add(written)
  timer ??= setTimeout(flush, 0)
}

/** The answer for a name now: its path in the folder, null if it isn't one, undefined while
    it's being looked up. */
export const fileNow = (root: string, written: string) => found.get(keyOf(root, written))?.file

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The file a name in a settled reply is in the chat's folder `root` (see `fileNow`). */
export function useFile(root: string, written: string): string | null | undefined {
  useEffect(() => askFile(root, written), [root, written])
  return useSyncExternalStore(subscribe, () => fileNow(root, written))
}

/**
 * A reply in the folder `root` has settled: the agent may have made files since their names
 * were looked up, so names not found are looked up again (and the list read again for them).
 */
export function staleFiles(root: string) {
  listedAt.delete(root)
  for (const dir of folders.keys()) if (dir.startsWith(root)) folders.delete(dir)
  for (const [key, one] of found)
    if (one.file === null && key.startsWith(`${root}\0`)) found.delete(key)
}

/** Forgets everything (tests). */
export function forgetFiles() {
  clearTimeout(timer)
  timer = undefined
  lists.clear()
  listedAt.clear()
  folders.clear()
  found.clear()
  waiting.clear()
}
