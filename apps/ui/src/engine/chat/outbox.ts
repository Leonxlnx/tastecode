/**
 * Keep sends locally until the server accepts them. On restart, check the submission id
 * against history and the queue before returning a draft. Never resend automatically.
 */
import type { ChatPart, ChatSetup } from '@yolren/contracts'
import type { DomainEvent, QueuedTurn } from '../core/dev'
import type { Kept, SourceId } from '../core/types'
import { isRecord, isString } from '../lib/fast-validation'
import { keepStorageNow } from '../lib/keep-storage'
import { parseSavedStart, type SavedStart } from './failed-starts'
import { fileMark } from './voice-messages'

export const OUTBOX_KEY = 'tastecode.ui.outbox'
/** Maximum persisted unsent submissions kept across restarts (newest stay). */
const MOST = 100
/** Largest inline base64 image kept verbatim in outbox storage before compacting. */
const INLINE_IMAGE_MAX = 256 * 1024
/** Largest recording kept (base64, about 23 seconds): more than a picture's, as it is nowhere
    else until the server has it. */
const INLINE_VOICE_MAX = 1_500_000
/** Largest pasted text file kept verbatim in outbox storage (matches service.ts PASTED_MAX). */
const PASTED_STORAGE_MAX = 200_000
/** Aggressive pasted text cap when storage quota is tight. */
const PASTED_COMPACT_MAX = 16_000

/** How long a message waits for the connection. Then its words are back in the box: one that goes
    by itself long after it was written may no longer be meant. */
export const LINE_WAIT_MS = 5 * 60_000

/** Notice shown when a message did not reach the server before the window closed. */
export const NOT_SENT_BEFORE_CLOSE =
  'That message wasn’t sent before the app closed. Send it again when you’re ready.'
/** Notice shown when a message waiting to move agents did not go out before the window closed. */
export const NOT_SENT_BEFORE_CLOSE_MOVE =
  'That message wasn’t sent before the app closed (it was waiting to switch agents). Send it again when you’re ready.'

/** Stands beside a recording too long to keep, in a message that comes back after a restart. */
const VOICE_NOT_KEPT = '(this recording was too long to keep)'

/** Start options for a new chat that has not been created on the server yet. */
export type OutboxStart = SavedStart

/** A message persisted from `chat.send` until the server owns it or it is cancelled/recovered. */
export type OutboxEntry = {
  /** Client submission id (`local:...`, etc.), matched against server history and queue. */
  id: string
  /** The window's chat id (`chat.ui`). */
  chat: string
  /** The server's thread id, once known. */
  thread?: string
  /** The message parts as sent (bounded safely for storage). */
  parts: ChatPart[]
  /** The setup it was sent with. */
  setup: ChatSetup
  /** When the message was submitted (epoch ms). */
  at: number
  /** True once `thread.sendTurn` was dispatched (the server might have received it). */
  asked?: boolean
  /** Another source the chat was asked to move to for this message. */
  move?: SourceId
  /** Start metadata for a new chat not yet created on the server. */
  start?: OutboxStart
}

function parsePart(value: unknown): ChatPart | undefined {
  if (!isRecord(value)) return undefined
  const { text, passedOn, formReply, image, file } = value
  if (isString(text)) {
    return {
      text,
      ...(passedOn === true ? { passedOn } : {}),
      ...(formReply === true ? { formReply } : {}),
    }
  }
  if (isRecord(image)) {
    const { name, mime, data, path } = image
    if (isString(name) && isString(mime) && isString(data)) {
      return { image: { name, mime, data, ...(isString(path) && path ? { path } : {}) } }
    }
  }
  if (isRecord(file) && isString(file.name)) {
    const { name, path, text, voice } = file
    return {
      file: {
        name,
        ...(isString(path) && path ? { path } : {}),
        ...(isString(text) ? { text } : {}),
        ...(isString(voice) && voice ? { voice } : {}),
      },
    }
  }
  return undefined
}

function parseEntry(value: unknown): OutboxEntry | undefined {
  if (!isRecord(value)) return undefined
  const { id, chat, thread, setup, at, asked, move } = value
  if (
    !isString(id) ||
    !id ||
    !isString(chat) ||
    !chat ||
    !Array.isArray(value.parts) ||
    !isRecord(setup) ||
    !isString(setup.agent) ||
    typeof at !== 'number'
  )
    return undefined
  const parts = value.parts.map(parsePart).filter((part) => part !== undefined)
  if (parts.length === 0) return undefined
  const start = parseSavedStart(value.start)
  return {
    id,
    chat,
    ...(isString(thread) && thread ? { thread } : {}),
    parts,
    setup: setup as ChatSetup,
    at,
    ...(asked === true ? { asked } : {}),
    ...(isString(move) && move ? { move } : {}),
    ...(start ? { start } : {}),
  }
}

/** Drop thumbnails, keeping disk paths even when an inline image is too large to keep. */
export function compactPartsForStorage(parts: readonly ChatPart[], aggressive = false): ChatPart[] {
  const cap = aggressive ? PASTED_COMPACT_MAX : PASTED_STORAGE_MAX
  return parts.map((part): ChatPart => {
    if ('text' in part) {
      return {
        text: part.text,
        ...(part.passedOn ? { passedOn: true } : {}),
        ...(part.formReply ? { formReply: true } : {}),
      }
    }
    if ('image' in part) {
      const { name, mime, data, path } = part.image
      return !aggressive && data.length <= INLINE_IMAGE_MAX
        ? { image: { name, mime, data, ...(path ? { path } : {}) } }
        : { file: { name, ...(path ? { path } : {}) } }
    }
    const { name, path, text, voice } = part.file
    // Its name alone would come back as a recording with nothing in it.
    if (voice && !path && (aggressive || voice.length > INLINE_VOICE_MAX))
      return { text: ` ${fileMark(name)} ${VOICE_NOT_KEPT} ` }
    return {
      file: {
        name,
        ...(path ? { path } : {}),
        ...(text !== undefined ? { text: text.slice(0, cap) } : {}),
        ...(voice && !path ? { voice } : {}),
      },
    }
  })
}

function compactEntry(entry: OutboxEntry, aggressive: boolean): OutboxEntry {
  return {
    ...entry,
    parts: compactPartsForStorage(entry.parts, aggressive),
  }
}

export function keptOutbox(kept: Kept) {
  function read(): OutboxEntry[] {
    try {
      const saved: unknown = JSON.parse(kept.getItem(OUTBOX_KEY) ?? '[]')
      return Array.isArray(saved) ? saved.map(parseEntry).filter((one) => one !== undefined) : []
    } catch {
      return []
    }
  }

  function trySave(list: OutboxEntry[], now: boolean): boolean {
    try {
      const raw = JSON.stringify(list)
      kept.setItem(OUTBOX_KEY, raw)
      if (now) keepStorageNow()
      return kept.getItem(OUTBOX_KEY) === raw
    } catch {
      return false
    }
  }

  function write(list: OutboxEntry[], now = true) {
    const trimmed = list.slice(-MOST).map((one) => compactEntry(one, false))
    if (trySave(trimmed, now)) return
    // Quota pressure: strip inline image blobs / large pasted blobs while keeping text & paths.
    const compact = trimmed.map((one) => compactEntry(one, true))
    if (trySave(compact, now)) return
    // Still tight: evict oldest entries until the newest fit.
    for (let drop = 1; drop < compact.length; drop += 1) {
      if (trySave(compact.slice(drop), now)) return
    }
  }

  function forgetMatching(matches: (one: OutboxEntry) => boolean, now = true) {
    const list = read()
    const left = list.filter((one) => !matches(one))
    if (left.length !== list.length) write(left, now)
  }

  return {
    all: read,
    forChat(chat: string): OutboxEntry[] {
      return read().filter((one) => one.chat === chat)
    },
    keep(entry: OutboxEntry) {
      const normalized = parseEntry(entry)
      if (!normalized) return
      write([...read().filter((was) => was.id !== normalized.id), normalized])
    },
    /** Records the server's thread id once `thread.start` resolves, dropping `start`. */
    attachThread(chat: string, thread: string) {
      if (!thread) return
      const list = read()
      let changed = false
      for (const one of list) {
        if (one.chat !== chat) continue
        delete one.start
        one.thread = thread
        changed = true
      }
      if (changed) write(list)
    },
    /** Marks that `thread.sendTurn` was dispatched so recovery knows the server may have it. */
    markAsked(id: string) {
      const list = read()
      const one = list.find((entry) => entry.id === id)
      if (!one || one.asked) return
      one.asked = true
      write(list)
    },
    /** Updates the title of an unstarted new chat if renamed while starting. */
    retitle(chat: string, title: string) {
      const list = read()
      let changed = false
      for (const one of list) {
        if (one.chat !== chat || !one.start) continue
        one.start.summary.title = title
        one.start.named = true
        changed = true
      }
      if (changed) write(list)
    },
    /** Reorders stored entries for `chat` to match `ids` while leaving other chats intact. */
    reorder(chat: string, ids: readonly string[]) {
      const list = read()
      const chatEntries = list.filter((one) => one.chat === chat)
      if (chatEntries.length < 2) return
      const byId = new Map(chatEntries.map((one) => [one.id, one]))
      const ordered: OutboxEntry[] = []
      for (const id of ids) {
        const hit = byId.get(id)
        if (!hit) continue
        ordered.push(hit)
        byId.delete(id)
      }
      for (const one of chatEntries) if (byId.has(one.id)) ordered.push(one)
      let at = 0
      const next = list.map((one) => (one.chat === chat ? ordered[at++]! : one))
      write(next)
    },
    forget: (id: string) => forgetMatching((one) => one.id === id),
    /** Its words go back to their box, whose draft reaches the disk within two seconds. This goes
        with it: on the disk alone, it would leave the words in neither place for that long. */
    handBack: (id: string) => forgetMatching((one) => one.id === id, false),
    forgetChat: (chat: string) => forgetMatching((one) => one.chat === chat),
  }
}

/* ---------- Startup Reconciliation ---------- */

/**
 * Whether the server already owns submission `id`: either in its event log as a user message,
 * or in its pending queue (by queued turn `id` or `clientSubmissionId`).
 */
export function serverOwnsSubmission(
  id: string,
  historyEvents: readonly { event: DomainEvent }[],
  queueItems: readonly (QueuedTurn & { clientSubmissionId?: string })[],
): boolean {
  return (
    queueItems.some((item) => item.id === id || item.clientSubmissionId === id) ||
    historyEvents.some(
      ({ event }) =>
        (event.type === 'item.started' || event.type === 'item.completed') &&
        event.item.type === 'message' &&
        event.item.role === 'user' &&
        event.item.id === id,
    )
  )
}

export type OutboxRecoveryPlan = {
  /** New chats whose `thread.start` never completed: restore row/options + draft back to box. */
  unstarted: Array<{ chat: string; start: OutboxStart; entries: OutboxEntry[] }>
  /** Existing threads present on the server: reconcile against history + queue before recovery. */
  reconcile: Array<{ chat: string; thread: string; entries: OutboxEntry[] }>
  /** Entries whose chat the server does not list: deleted, hidden with its project, or invalid. */
  orphans: OutboxEntry[]
}

/**
 * Classifies persisted outbox entries from a previous window run so startup recovery never
 * duplicates a server-owned message and never hands a draft to the wrong chat.
 */
export function planOutboxRecovery(
  entries: readonly OutboxEntry[],
  lookup: {
    threadOf(chat: string): string | undefined
    hasSession(threadId: string): boolean
  },
): OutboxRecoveryPlan {
  const unstartedMap = new Map<string, OutboxRecoveryPlan['unstarted'][number]>()
  const reconcileMap = new Map<string, OutboxRecoveryPlan['reconcile'][number]>()
  const orphans: OutboxEntry[] = []

  for (const entry of entries) {
    const { chat, start } = entry
    const thread = entry.thread ?? lookup.threadOf(chat)
    if (thread && lookup.hasSession(thread)) {
      const group = reconcileMap.get(thread)
      if (group) group.entries.push(entry)
      else reconcileMap.set(thread, { chat, thread, entries: [entry] })
    } else if (!thread && start) {
      const group = unstartedMap.get(chat)
      if (group) group.entries.push(entry)
      else unstartedMap.set(chat, { chat, start, entries: [entry] })
    } else orphans.push(entry)
  }

  return {
    unstarted: [...unstartedMap.values()],
    reconcile: [...reconcileMap.values()],
    orphans,
  }
}

/**
 * Splits a thread's leftover outbox entries into those already owned by the server (`owned`)
 * and those absent from both history and queue (`missing`, safe to hand back to the chat's box).
 */
export function reconcileThreadEntries(
  entries: readonly OutboxEntry[],
  historyEvents: readonly { event: DomainEvent }[],
  queueItems: readonly (QueuedTurn & { clientSubmissionId?: string })[],
): { owned: OutboxEntry[]; missing: OutboxEntry[] } {
  const owned: OutboxEntry[] = []
  const missing: OutboxEntry[] = []
  for (const entry of entries) {
    if (serverOwnsSubmission(entry.id, historyEvents, queueItems)) owned.push(entry)
    else missing.push(entry)
  }
  return { owned, missing }
}

/* ---------- Local Pending-Send Queue ---------- */

export type PendingItem<M = unknown> = {
  id: string
  chat: string
  /** Whether this item is shown with `queued: true` in the chat's mirror. */
  queued: boolean
  /** Move notice id currently shown above this item while it waits for a turn to end. */
  moveSign?: string
  /** Target source this message asked to move the chat to, if any. */
  move?: SourceId
  /** True once `thread.sendTurn` was dispatched (from here server queue controls apply). */
  dispatched: boolean
  /** True while the pump is actively processing this item. */
  active: boolean
  /** True if cancelled locally before dispatch. */
  cancelled: boolean
  /** True if yielded back to the queue because another item was moved/promoted ahead of it. */
  yielded: boolean
  /** Wakes an active item waiting for a running turn to end (for cancel / reorder / promote). */
  wake?: () => void
  /** Caller-owned delivery payload. */
  data: M
}

export type CancelResult<M> =
  | {
      ok: true
      item: PendingItem<M>
      wasActive: boolean
      moveSign?: string
      remaining: PendingItem<M>[]
    }
  | { ok: false }

export type ReorderResult =
  { ok: true; changed: boolean; order: string[]; yieldedSign?: string } | { ok: false }

/**
 * Tracks all unsent messages per chat while they wait locally (for `thread.start`, for a turn
 * to end before moving agents, or chained behind an earlier unsent message). Supports local
 * cancel, reorder, and promote until `markDispatched` transfers ownership to the server.
 */
export function createPendingQueue<M = unknown>() {
  const byChat = new Map<string, PendingItem<M>[]>()

  const listOf = (chat: string) => byChat.get(chat) ?? []

  const unsent = (item: PendingItem<M>) => !item.dispatched && !item.cancelled
  const locked = (item: PendingItem<M>) => item.dispatched || (item.active && !item.wake)
  const ids = (list: PendingItem<M>[]) => list.filter(unsent).map((item) => item.id)

  function detach(item: PendingItem<M>) {
    const wake = item.wake
    item.wake = undefined
    item.moveSign = undefined
    return wake
  }

  function remove(chat: string, list: PendingItem<M>[], at: number) {
    list.splice(at, 1)
    if (!list.length) byChat.delete(chat)
  }

  function reorder(chat: string, id: string, direction: 'up' | 'down' | 'front'): ReorderResult {
    const list = listOf(chat)
    const at = list.findIndex((one) => one.id === id && unsent(one))
    if (at < 0) return { ok: false }
    const item = list[at]!
    const target =
      direction === 'front'
        ? list.findIndex((one) => !locked(one))
        : at + (direction === 'up' ? -1 : 1)
    const other = list[target]
    if (!other || at === target || locked(item) || locked(other))
      return { ok: true, changed: false, order: ids(list) }

    list.splice(at, 1)
    list.splice(target, 0, item)
    const displaced = at < target ? item : other
    let yieldedSign: string | undefined
    if (displaced.active && displaced.wake) {
      displaced.yielded = true
      yieldedSign = displaced.moveSign
      const wake = detach(displaced)
      wake?.()
    }
    return {
      ok: true,
      changed: true,
      order: ids(list),
      ...(yieldedSign ? { yieldedSign } : {}),
    }
  }

  return {
    enqueue(
      chat: string,
      input: Omit<PendingItem<M>, 'dispatched' | 'active' | 'cancelled' | 'yielded'>,
    ): PendingItem<M> {
      const item: PendingItem<M> = {
        ...input,
        dispatched: false,
        active: false,
        cancelled: false,
        yielded: false,
      }
      const list = byChat.get(chat)
      if (list) list.push(item)
      else byChat.set(chat, [item])
      return item
    },

    /** Claims the next non-cancelled, non-dispatched item to deliver for `chat`. */
    next(chat: string): PendingItem<M> | undefined {
      const item = listOf(chat).find((one) => unsent(one) && !one.active)
      if (!item) return undefined
      item.active = true
      item.yielded = false
      return item
    },

    /** Transfers ownership to the server (`thread.sendTurn` dispatched). */
    markDispatched(chat: string, id: string) {
      const item = listOf(chat).find((one) => one.id === id)
      if (!item) return
      item.dispatched = true
      detach(item)
    },

    /** Releases an active item back into the queue at its current position after a yield. */
    yieldActive(chat: string, id: string) {
      const item = listOf(chat).find((one) => one.id === id)
      if (!item) return
      item.active = false
      item.yielded = false
      detach(item)
    },

    /** Removes an item once delivery finishes (succeeded, failed, or aborted). */
    finish(chat: string, id: string) {
      const list = listOf(chat)
      const at = list.findIndex((one) => one.id === id)
      if (at >= 0) remove(chat, list, at)
    },

    /** Cancels a locally pending unsent item before dispatch (`chat.unqueue`). */
    cancel(chat: string, id: string): CancelResult<M> {
      const list = listOf(chat)
      const at = list.findIndex((one) => one.id === id)
      const item = list[at]
      if (!item || !unsent(item)) return { ok: false }
      item.cancelled = true
      const { active: wasActive, moveSign } = item
      const wake = detach(item)
      remove(chat, list, at)
      wake?.()
      return {
        ok: true,
        item,
        wasActive,
        ...(moveSign ? { moveSign } : {}),
        remaining: [...listOf(chat)],
      }
    },

    /** Cancels every locally pending unsent item for a chat (when the chat is deleted). */
    cancelAll(chat: string): PendingItem<M>[] {
      const list = byChat.get(chat)
      if (!list) return []
      const removed: PendingItem<M>[] = []
      const kept: PendingItem<M>[] = []
      for (const item of list) {
        if (item.dispatched) {
          kept.push(item)
          continue
        }
        item.cancelled = true
        const wake = detach(item)
        removed.push(item)
        wake?.()
      }
      if (kept.length > 0) byChat.set(chat, kept)
      else byChat.delete(chat)
      return removed
    },

    move: (chat: string, id: string, direction: 'up' | 'down') => reorder(chat, id, direction),
    promote: (chat: string, id: string) => reorder(chat, id, 'front'),

    hasPending(chat: string, id?: string): boolean {
      return listOf(chat).some((one) => (id === undefined || one.id === id) && unsent(one))
    },

    queuedIds(chat: string): string[] {
      return listOf(chat)
        .filter((one) => one.queued && unsent(one))
        .map((one) => one.id)
    },

    /** Counts every unsent item as waiting from now. Gives those that did not before. */
    queueAll(chat: string): string[] {
      const fresh = listOf(chat).filter((one) => unsent(one) && !one.queued)
      for (const one of fresh) one.queued = true
      return ids(fresh)
    },

    allIds: (chat: string) => ids(listOf(chat)),
    /** What waits here still, in order; also the one whose turn it is. */
    waiting: (chat: string) => listOf(chat).filter(unsent),
    hasMove: (chat: string) => listOf(chat).some((one) => unsent(one) && Boolean(one.move)),
  }
}
