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

/** Chats whose answer is kept while another one is up. */
const CHATS_KEPT = 6

type Files = ReadonlyMap<string, SeenFile>

/** What a mark did, for taking it back. */
export type Marked = {
  /** The files as they were told before it. */
  was: readonly SeenFile[]
  /** Whether the list shown now says so. */
  shown: boolean
  /** What takes it back at the server; none when the server couldn't note it. */
  undo: Promise<string | undefined>
  taken?: true
}

const sameFile = (a: SeenFile | undefined, b: SeenFile) =>
  a?.id === b.id && a.state === b.state && a.since === b.since

/** `changes`: the folder's changes as last read, `round`: which look at the folder it is. */
export function useSeen(chat: string | null, changes: Changes | null, round: number) {
  const on = host.engine && chat !== null && changes?.repo === true
  const [files, setFiles] = useState<Files | null>(null)
  const [off, setOff] = useState(false)
  const latest = useRef(0)
  /** How often something was marked, and how often an answer older than a mark was asked again. */
  const marks = useRef(0)
  const [again, setAgain] = useState(0)
  const now = useRef(files)
  now.current = files
  /** The chat whose list is shown: what was marked in another one says nothing about it. */
  const shownChat = useRef(chat)
  shownChat.current = chat

  /** What each chat was told as another one came up: back in it, that stands until it is told anew. */
  const answers = useRef(new Map<string, Files>())

  useEffect(() => {
    latest.current++
    setFiles((chat !== null && answers.current.get(chat)) || null)
    setOff(false)
    return () => {
      if (chat === null || !now.current) return
      answers.current.delete(chat)
      answers.current.set(chat, now.current)
      if (answers.current.size > CHATS_KEPT)
        answers.current.delete(answers.current.keys().next().value ?? '')
    }
  }, [chat])

  /** Takes an answer: the whole list, or (`some`) only the files a mark named. */
  const take = useCallback((told: readonly SeenFile[], some: boolean) => {
    setFiles((was) => {
      if (some && !was) return was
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
    const marked = marks.current
    const paths = changes.files.slice(0, MOST).map((one) => one.file)
    const late = window.setTimeout(() => {
      if (now.current === null) setOff(true)
    }, WAIT_MS)
    void request((id) => ({ type: 'chat.seen', id, chat, paths }), 'chat.seenFiles').then(
      ({ files: told }) => {
        clearTimeout(late)
        if (asked !== latest.current) return
        // It may not know of what was marked meanwhile, and what else changed is owed.
        if (marked !== marks.current) return setAgain((n) => n + 1)
        setOff(!told)
        if (told) take(told, false)
      },
    )
    return () => clearTimeout(late)
  }, [on, chat, changes, round, again, take])

  /** Tells the server; its answer goes into the list only while that is still this chat's. */
  const tell = useCallback(
    async (
      seen: readonly SeenFile[],
      unseen: readonly SeenFile[],
      undo?: string,
      meant: () => boolean = () => true,
    ) => {
      if (chat === null) return undefined
      marks.current++
      const answer = await request(
        (id) => ({
          type: 'chat.markSeen',
          id,
          chat,
          seen: seen.map(({ path, id }) => ({ path, id })),
          unseen: unseen.map((one) => one.path),
          ...(undo === undefined ? {} : { undo }),
        }),
        'chat.seenFiles',
      )
      if (shownChat.current === chat && meant()) take(answer.files ?? [...seen, ...unseen], true)
      return answer.undo
    },
    [chat, take],
  )

  /** You looked at these, each as it was told when you did: one that says something else by now
      stays as it is told now. */
  const mark = useCallback(
    (looked: readonly SeenFile[]): Marked => {
      const here = shownChat.current === chat ? now.current : null
      const same = looked.filter(({ path, id }) => here?.get(path)?.id === id)
      const marked: Marked = {
        was: looked,
        shown: same.length > 0,
        undo: tell(looked, [], undefined, () => !marked.taken),
      }
      take(
        same.map(({ path, id }): SeenFile => ({ path, id, state: 'seen' })),
        true,
      )
      return marked
    },
    [chat, take, tell],
  )

  /** The files of a mark stand as they did before it, with what was known of them. */
  const takeBack = useCallback(
    (marked: Marked) => {
      marked.taken = true
      marks.current++
      take(marked.was, true)
      // The mark first: a server still noting it has nothing to take back yet.
      void marked.undo.then((undo) => tell([], marked.was, undo))
    },
    [take, tell],
  )

  /** You want this file as new again. */
  const unmark = useCallback(
    (path: string) => {
      const file = now.current?.get(path)
      if (!file) return
      take([{ path, id: file.id, state: 'new' }], true)
      void tell([], [file])
    },
    [take, tell],
  )

  return {
    /** What was looked at can be told here. */
    on: on && !off,
    /** By path; null while it's still asked. */
    files,
    mark,
    takeBack,
    unmark,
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

/** Every file the chat has changed so far, as the chat names them: those of the turns that ended
    and those of the one at work. */
export function chatFiles(items: readonly ChatItem[]): string[] {
  const paths = new Set<string>()
  for (const item of items) {
    if (item.kind === 'turn') for (const file of item.files) paths.add(file.path)
    else if (item.kind === 'tool' && item.file && item.state === 'done') paths.add(item.file.path)
  }
  return [...paths]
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
