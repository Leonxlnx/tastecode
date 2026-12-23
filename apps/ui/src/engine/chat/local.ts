/**
 * What the chat half keeps on this machine because the server has no place for it:
 *
 * - Aliases. The window names a new chat's id itself, so it can show the chat at once; the
 *   server names its own (`thread.start` takes none). The window's id stays the chat's id in
 *   this interface for good (its tabs and pins are kept under it), so both are remembered.
 * - Kinds. A side chat and the Files editor's agent are ordinary chats on the server; which
 *   they are is only known here.
 * - Unread marks you set yourself ("mark as unread"), and chats that finished while they
 *   weren't looked at: the server counts a chat read whenever its history is read, which the
 *   engine also does for chats nobody is looking at.
 *
 * The app's other windows (a popped-out side chat) keep theirs in the same place: each change
 * is made to what is stored now, never to what this window read when it opened.
 */
import type { ChatKind } from '@yolren/contracts'
import type { Kept } from '../core/types'

const ALIASES = 'tastecode.ui.chatAliases'
const KINDS = 'tastecode.ui.chatKinds'
const UNREAD = 'tastecode.ui.unread'
export const LOCAL_KEYS: ReadonlySet<string> = new Set([ALIASES, KINDS, UNREAD])
/** The most unread marks kept: the newest stay. Aliases and kinds have no limit, they go only
    with their chat: without its alias an old chat's tab, draft and place in the list would
    belong to no chat, and without its kind a side chat would show up in the list. */
const MOST_UNREAD = 500

function read<T>(kept: Kept, key: string, ok: (value: unknown) => value is T): T[] {
  try {
    const saved: unknown = JSON.parse(kept.getItem(key) ?? '[]')
    return Array.isArray(saved) ? saved.filter(ok) : []
  } catch {
    return []
  }
}

const isPair = (value: unknown): value is [string, string] =>
  Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string'
const isText = (value: unknown): value is string => typeof value === 'string'

export type Local = {
  /** The id the window knows a chat by: its own for one it made, else the server's. */
  uiId(threadId: string): string
  /** The server's id for one of the window's, when it's one the window made. */
  aliased(uiId: string): string | undefined
  alias(uiId: string, threadId: string): void
  kind(threadId: string): ChatKind | undefined
  setKind(threadId: string, kind: ChatKind): void
  unread(threadId: string): boolean
  setUnread(threadId: string, unread: boolean): void
  forget(threadId: string): void
  /** Reads again what another window of the app may have written. */
  reload(): void
}

export function createLocal(kept: Kept): Local {
  let toThread = new Map<string, string>()
  let toUi = new Map<string, string>()
  let kinds = new Map<string, ChatKind>()
  let unread = new Set<string>()

  function load() {
    toThread = new Map(read(kept, ALIASES, isPair))
    toUi = new Map([...toThread].map(([ui, thread]) => [thread, ui]))
    kinds = new Map(
      read(kept, KINDS, isPair).flatMap(([thread, kind]): [string, ChatKind][] =>
        kind === 'side' || kind === 'inline' ? [[thread, kind]] : [],
      ),
    )
    unread = new Set(read(kept, UNREAD, isText))
  }
  load()

  /** The storage took no write of ours (full, or off): what this window holds is all there is. */
  let refused = false
  const reload = () => {
    if (!refused) load()
  }
  const save = (key: string, list: unknown[]) => {
    const text = JSON.stringify(list)
    kept.setItem(key, text)
    refused = kept.getItem(key) !== text
  }
  const saveUnread = () => save(UNREAD, [...unread].slice(-MOST_UNREAD))

  return {
    uiId: (threadId) => toUi.get(threadId) ?? threadId,
    aliased: (uiId) => toThread.get(uiId),
    alias(uiId, threadId) {
      if (uiId === threadId) return
      reload()
      toThread.set(uiId, threadId)
      toUi.set(threadId, uiId)
      save(ALIASES, [...toThread])
    },
    kind: (threadId) => kinds.get(threadId),
    setKind(threadId, kind) {
      reload()
      kinds.set(threadId, kind)
      save(KINDS, [...kinds])
    },
    unread: (threadId) => unread.has(threadId),
    setUnread(threadId, on) {
      reload()
      if (unread.has(threadId) === on) return
      if (on) unread.add(threadId)
      else unread.delete(threadId)
      saveUnread()
    },
    forget(threadId) {
      reload()
      const ui = toUi.get(threadId)
      if (ui !== undefined) {
        toUi.delete(threadId)
        toThread.delete(ui)
        save(ALIASES, [...toThread])
      }
      if (kinds.delete(threadId)) save(KINDS, [...kinds])
      if (unread.delete(threadId)) saveUnread()
    },
    reload,
  }
}
