/**
 * What you have looked at of a chat's changes, for Changes' first list (New) and for a file that
 * changed again ("since you looked"). The server keeps it per chat (engine/chat/review.ts) by
 * what a file held, so a file is new again exactly when it changed.
 *
 * You looked at a file when you say so (Mark seen, Keep file), or when you close its diff after
 * it stood open for `READ_MS`. Where it can't be told (a plain browser, no chat, an answer that
 * doesn't come) Changes lists everything, as it does without a chat.
 */
import type { ChatFile, ChatItem, SeenFile } from '@yolren/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { host, request, type Changes } from '../../host'

/** How long a diff stands open before closing it says you looked at it. */
export const READ_MS = 2000
/** How long Changes waits to be told what's new before it lists, or shows, everything. */
const WAIT_MS = 3000
/** Files asked about at once; past it a file counts as new. */
const MOST = 5000

type Files = ReadonlyMap<string, SeenFile>

const sameFile = (a: SeenFile | undefined, b: SeenFile) =>
  a?.id === b.id && a.state === b.state && a.since === b.since

/** `changes`: the folder's changes as last read, `round`: which look at the folder it is. */
export function useSeen(chat: string | null, changes: Changes | null, round: number) {
  const on = host.engine && chat !== null && changes?.repo === true
  const [files, setFiles] = useState<Files | null>(null)
  const [off, setOff] = useState(false)
  const latest = useRef(0)
  const now = useRef(files)
  now.current = files

  useEffect(() => {
    latest.current++
    setFiles(null)
    setOff(false)
  }, [chat])

  /** Takes an answer: the whole list, or (`some`) only the files a mark named. */
  const take = useCallback((told: SeenFile[], some: boolean) => {
    setFiles((was) => {
      if (was && told.every((one) => sameFile(was.get(one.path), one)))
        if (some || told.length === was.size) return was
      return new Map([
        ...(some && was ? was : []),
        ...told.map((one): [string, SeenFile] => [one.path, one]),
      ])
    })
  }, [])

  useEffect(() => {
    if (!on || chat === null || !changes) return
    const asked = ++latest.current
    const paths = changes.files.slice(0, MOST).map((one) => one.file)
    const late = window.setTimeout(() => {
      if (now.current === null) setOff(true)
    }, WAIT_MS)
    void request((id) => ({ type: 'chat.seen', id, chat, paths }), 'chat.seenFiles').then(
      ({ files: told }) => {
        clearTimeout(late)
        if (asked !== latest.current) return
        setOff(!told)
        if (told) take(told, false)
      },
    )
    return () => clearTimeout(late)
  }, [on, chat, changes, round, take])

  /** You looked at `seen` as they were last told, or want `unseen` as new again. */
  const mark = useCallback(
    (seen: readonly string[], unseen: readonly string[] = []) => {
      const shown = now.current
      if (chat === null || !shown) return
      const looked = seen.flatMap((path) => shown.get(path) ?? [])
      const again = unseen.flatMap((path) => shown.get(path) ?? [])
      if (looked.length + again.length === 0) return
      latest.current++
      take(
        [
          ...looked.map(({ path, id }): SeenFile => ({ path, id, state: 'seen' })),
          ...again.map(({ path, id }): SeenFile => ({ path, id, state: 'new' })),
        ],
        true,
      )
      void request(
        (id) => ({
          type: 'chat.markSeen',
          id,
          chat,
          seen: looked.map(({ path, id }) => ({ path, id })),
          unseen: again.map((one) => one.path),
        }),
        'chat.seenFiles',
      ).then(({ files: told }) => take(told ?? [...looked, ...again], true))
    },
    [chat, take],
  )

  return {
    /** What was looked at can be told here. */
    on: on && !off,
    /** By path; null while it's still asked. */
    files,
    mark,
  }
}

/** What is new in a file since you looked at it, while its diff is open: undefined while it's
    read, null when the whole diff is all there is to show. */
export function useSince(
  chat: string | null,
  file: SeenFile | undefined,
  open: boolean,
): string | null | undefined {
  const [got, setGot] = useState<{ path: string; id: string; patch: string | null }>()
  const path = file?.state === 'again' && file.since ? file.path : undefined
  const id = path === undefined ? undefined : file?.id
  useEffect(() => {
    if (!open || chat === null || path === undefined || id === undefined) return
    // Told once: an answer that comes after the whole diff was shown doesn't swap it under the
    // reader's eyes.
    let waiting = true
    const tell = (patch: string | null) => {
      if (!waiting) return
      waiting = false
      setGot({ path, id, patch: patch || null })
    }
    const late = window.setTimeout(() => tell(null), WAIT_MS)
    void request((ask) => ({ type: 'chat.since', id: ask, chat, path }), 'chat.sincePatch').then(
      ({ patch }) => tell(patch),
    )
    return () => {
      waiting = false
      clearTimeout(late)
    }
  }, [chat, path, id, open])
  if (path === undefined) return null
  return got?.path === path ? got.patch : undefined
}

/** The files the chat's newest turn changed, as the chat names them: the one at work, or the
    one that ended last. */
export function turnFiles(items: readonly ChatItem[]): ChatFile[] {
  const files: ChatFile[] = []
  let atWork = false
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.kind === 'turn') return atWork ? files : item.files
    if (item.kind === 'tool' && item.file && item.state === 'done') files.push(item.file)
    // Neither a message still waiting for its turn nor a note on the chat starts one.
    const aside = item.kind === 'notice' || item.kind === 'wrap'
    if (!aside && (item.kind !== 'user' || !item.queued)) atWork = true
  }
  return files
}

const slashes = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '')

/**
 * Tells whether one of the folder's changed files (paths from the repository's top) is among
 * `files`, which a chat names in full or from its own folder.
 */
export function among(files: readonly string[], root: string, folder: string) {
  const top = slashes(root)
  // A drive letter's case and a folder's don't matter on Windows; elsewhere they do.
  const loose = /^[a-zA-Z]:/.test(top)
  const key = (path: string) => (loose ? path.toLowerCase() : path)
  const full = (path: string) =>
    /^([a-zA-Z]:)?\//.test(path) ? path : `${slashes(folder)}/${path.replace(/^\.\//, '')}`
  const named = new Set(files.map((path) => key(full(slashes(path)))))
  return (file: string) => named.has(key(`${top}/${file}`))
}
