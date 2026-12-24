/**
 * Persistent outbox and local pending-send queue for messages between Send and server acceptance
 * (`thread.sendTurn`).
 *
 * - **Persistence (`keptOutbox`)**: Every outgoing message is written to storage on `chat.send`
 *   and forgotten once `thread.sendTurn` is accepted, cleanly refused, cancelled locally, or
 *   reconciled on the next start. Large inline attachments are compacted safely so storage quota
 *   is never exhausted and file paths on disk are preserved.
 * - **Reconciliation (`planOutboxRecovery`, `reconcileThreadEntries`)**: On the next start,
 *   leftover submissions are checked against both server history and server queue by
 *   `clientSubmissionId` before handing anything back as a draft. Nothing is ever auto-sent,
 *   duplicated, or handed back to the wrong chat.
 * - **Local pending queue (`createPendingQueue`)**: Tracks all unsent messages waiting locally
 *   (for `thread.start`, for a turn to end before `thread.changeProvider`, or chained behind an
 *   earlier unsent message) so cancel (`chat.unqueue`), edit, reorder (`chat.moveQueued`), and
 *   send-now (`chat.queued` / `chat.steer`) work locally until server ownership begins.
 */
import type { ChatPart, ChatSetup, ChatSummary, ChatWhere } from '@yolren/contracts'
import type { DomainEvent, QueuedTurn } from '../core/dev'
import type { Kept, SourceId } from '../core/types'
import { sanitizeWhere } from './failed-starts'

export const OUTBOX_KEY = 'tastecode.ui.outbox'
/** Maximum persisted unsent submissions kept across restarts (newest stay). */
const MOST = 100
/** Largest inline base64 image kept verbatim in outbox storage before compacting. */
const INLINE_IMAGE_MAX = 256 * 1024
/** Largest pasted text file kept verbatim in outbox storage (matches service.ts PASTED_MAX). */
const PASTED_STORAGE_MAX = 200_000
/** Aggressive pasted text cap when storage quota is tight. */
const PASTED_COMPACT_MAX = 16_000

/** Notice shown when a message did not reach the server before the window closed. */
export const NOT_SENT_BEFORE_CLOSE =
  "That message wasn't sent before the app closed. Send it again when you're ready."
/** Notice shown when a message waiting to move agents did not go out before the window closed. */
export const NOT_SENT_BEFORE_CLOSE_MOVE =
  "That message wasn't sent before the app closed (it was waiting to switch agents). Send it again when you're ready."

/** Start options for a new chat that has not been created on the server yet. */
export type OutboxStart = {
  summary: ChatSummary
  where?: ChatWhere
  from?: string
  account?: string
}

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

function isSummary(value: unknown): value is ChatSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Partial<ChatSummary>
  return (
    typeof row.id === 'string' &&
    typeof row.title === 'string' &&
    typeof row.cwd === 'string' &&
    typeof row.agent === 'string' &&
    typeof row.created === 'number' &&
    typeof row.updated === 'number'
  )
}

function parsePart(value: unknown): ChatPart | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw['text'] === 'string') {
    return {
      text: raw['text'],
      ...(raw['passedOn'] === true ? { passedOn: true as const } : {}),
      ...(raw['formReply'] === true ? { formReply: true as const } : {}),
    }
  }
  if (raw['image'] && typeof raw['image'] === 'object' && !Array.isArray(raw['image'])) {
    const img = raw['image'] as Record<string, unknown>
    if (
      typeof img['name'] === 'string' &&
      typeof img['mime'] === 'string' &&
      typeof img['data'] === 'string'
    ) {
      return {
        image: {
          name: img['name'],
          mime: img['mime'],
          data: img['data'],
          ...(typeof img['path'] === 'string' && img['path'] ? { path: img['path'] } : {}),
        },
      }
    }
  }
  if (raw['file'] && typeof raw['file'] === 'object' && !Array.isArray(raw['file'])) {
    const file = raw['file'] as Record<string, unknown>
    if (typeof file['name'] === 'string') {
      return {
        file: {
          name: file['name'],
          ...(typeof file['path'] === 'string' && file['path'] ? { path: file['path'] } : {}),
          ...(typeof file['text'] === 'string' ? { text: file['text'] } : {}),
        },
      }
    }
  }
  return undefined
}

function parseStart(value: unknown): OutboxStart | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<Record<keyof OutboxStart, unknown>>
  if (!isSummary(raw.summary)) return undefined
  const cleanWhere = sanitizeWhere(raw.where)
  const cleanFrom = typeof raw.from === 'string' && raw.from ? raw.from : undefined
  const cleanAccount = typeof raw.account === 'string' && raw.account ? raw.account : undefined
  return {
    summary: raw.summary,
    ...(cleanWhere ? { where: cleanWhere } : {}),
    ...(cleanFrom ? { from: cleanFrom } : {}),
    ...(cleanAccount ? { account: cleanAccount } : {}),
  }
}

function parseEntry(value: unknown): OutboxEntry | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<Record<keyof OutboxEntry, unknown>>
  if (
    typeof raw.id !== 'string' ||
    !raw.id ||
    typeof raw.chat !== 'string' ||
    !raw.chat ||
    !Array.isArray(raw.parts) ||
    !raw.setup ||
    typeof raw.setup !== 'object' ||
    typeof (raw.setup as Partial<ChatSetup>).agent !== 'string' ||
    typeof raw.at !== 'number'
  )
    return undefined
  const parts: ChatPart[] = []
  for (const part of raw.parts) {
    const parsed = parsePart(part)
    if (parsed) parts.push(parsed)
  }
  if (parts.length === 0) return undefined
  const thread = typeof raw.thread === 'string' && raw.thread ? raw.thread : undefined
  const move = typeof raw.move === 'string' && raw.move ? raw.move : undefined
  const start = parseStart(raw.start)
  return {
    id: raw.id,
    chat: raw.chat,
    ...(thread ? { thread } : {}),
    parts,
    setup: raw.setup as ChatSetup,
    at: raw.at,
    ...(raw.asked === true ? { asked: true } : {}),
    ...(move ? { move } : {}),
    ...(start ? { start } : {}),
  }
}

/**
 * Compacts message parts so outbox persistence stays safely within browser storage limits.
 * Always drops image thumbnails (not needed to resend). Oversized inline images keep their
 * disk path as a file attachment when available so no file reference is lost.
 */
export function compactPartsForStorage(parts: readonly ChatPart[], aggressive = false): ChatPart[] {
  const out: ChatPart[] = []
  for (const part of parts) {
    if ('text' in part) {
      out.push({
        text: part.text,
        ...(part.passedOn ? { passedOn: true } : {}),
        ...(part.formReply ? { formReply: true } : {}),
      })
      continue
    }
    if ('image' in part) {
      const { name, mime, data, path } = part.image
      if (!aggressive && data.length <= INLINE_IMAGE_MAX) {
        out.push({ image: { name, mime, data, ...(path ? { path } : {}) } })
      } else if (path) {
        out.push({ file: { name, path } })
      } else {
        out.push({ file: { name } })
      }
      continue
    }
    const { name, path, text } = part.file
    const cap = aggressive ? PASTED_COMPACT_MAX : PASTED_STORAGE_MAX
    out.push({
      file: {
        name,
        ...(path ? { path } : {}),
        ...(text !== undefined ? { text: text.slice(0, cap) } : {}),
      },
    })
  }
  return out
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
      if (!Array.isArray(saved)) return []
      const out: OutboxEntry[] = []
      for (const item of saved) {
        const parsed = parseEntry(item)
        if (parsed) out.push(parsed)
      }
      return out
    } catch {
      return []
    }
  }

  function trySave(list: OutboxEntry[]): boolean {
    try {
      const raw = JSON.stringify(list)
      kept.setItem(OUTBOX_KEY, raw)
      return kept.getItem(OUTBOX_KEY) === raw
    } catch {
      return false
    }
  }

  function write(list: OutboxEntry[]) {
    const trimmed = list.slice(-MOST).map((one) => compactEntry(one, false))
    if (trySave(trimmed)) return
    // Quota pressure: strip inline image blobs / large pasted blobs while keeping text & paths.
    const compact = trimmed.map((one) => compactEntry(one, true))
    if (trySave(compact)) return
    // Still tight: evict oldest entries until the newest fit.
    for (let drop = 1; drop < compact.length; drop += 1) {
      if (trySave(compact.slice(drop))) return
    }
  }

  return {
    all(): OutboxEntry[] {
      return read()
    },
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
      const next = list.map((one) => {
        if (one.chat !== chat) return one
        changed = true
        const { start: _start, ...rest } = one
        return { ...rest, thread }
      })
      if (changed) write(next)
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
        one.start = { ...one.start, summary: { ...one.start.summary, title } }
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
      const placed = new Set<string>()
      for (const id of ids) {
        const hit = byId.get(id)
        if (!hit || placed.has(id)) continue
        placed.add(id)
        ordered.push(hit)
      }
      for (const one of chatEntries) if (!placed.has(one.id)) ordered.push(one)
      let at = 0
      const next = list.map((one) => (one.chat === chat ? ordered[at++]! : one))
      write(next)
    },
    forget(id: string) {
      const list = read()
      const left = list.filter((one) => one.id !== id)
      if (left.length !== list.length) write(left)
    },
    forgetChat(chat: string) {
      const list = read()
      const left = list.filter((one) => one.chat !== chat)
      if (left.length !== list.length) write(left)
    },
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
  for (const item of queueItems) {
    if (item.id === id || item.clientSubmissionId === id) return true
  }
  for (const entry of historyEvents) {
    const ev = entry.event
    if (
      (ev.type === 'item.started' || ev.type === 'item.completed') &&
      ev.item.type === 'message' &&
      ev.item.role === 'user' &&
      ev.item.id === id
    ) {
      return true
    }
  }
  return false
}

export type OutboxRecoveryPlan = {
  /** New chats whose `thread.start` never completed: restore row/options + draft back to box. */
  unstarted: Array<{ chat: string; start: OutboxStart; entries: OutboxEntry[] }>
  /** Existing threads present on the server: reconcile against history + queue before recovery. */
  reconcile: Array<{ chat: string; thread: string; entries: OutboxEntry[] }>
  /** Entries whose target thread was deleted on the server (or invalid): forget without routing. */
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
  const unstartedMap = new Map<
    string,
    { chat: string; start: OutboxStart; entries: OutboxEntry[] }
  >()
  const reconcileMap = new Map<string, { chat: string; thread: string; entries: OutboxEntry[] }>()
  const orphans: OutboxEntry[] = []

  for (const entry of entries) {
    const thread = entry.thread ?? lookup.threadOf(entry.chat)
    if (thread) {
      if (!lookup.hasSession(thread)) {
        orphans.push(entry)
        continue
      }
      const group = reconcileMap.get(thread)
      if (group) group.entries.push(entry)
      else reconcileMap.set(thread, { chat: entry.chat, thread, entries: [entry] })
      continue
    }
    if (entry.start) {
      const group = unstartedMap.get(entry.chat)
      if (group) group.entries.push(entry)
      else unstartedMap.set(entry.chat, { chat: entry.chat, start: entry.start, entries: [entry] })
      continue
    }
    orphans.push(entry)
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

  function cleanup(chat: string) {
    const list = byChat.get(chat)
    if (list && list.length === 0) byChat.delete(chat)
  }

  /** Whether an item is locked in flight (actively executing past its interruptible wait). */
  const locked = (item: PendingItem<M>) => item.dispatched || (item.active && !item.wake)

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
      const list = listOf(chat)
      const item = list.find((one) => !one.cancelled && !one.dispatched && !one.active)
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
      item.wake = undefined
      item.moveSign = undefined
    },

    /** Releases an active item back into the queue at its current position after a yield. */
    yieldActive(chat: string, id: string) {
      const item = listOf(chat).find((one) => one.id === id)
      if (!item) return
      item.active = false
      item.yielded = false
      item.wake = undefined
      item.moveSign = undefined
    },

    /** Removes an item once delivery finishes (succeeded, failed, or aborted). */
    finish(chat: string, id: string) {
      const list = byChat.get(chat)
      if (!list) return
      const at = list.findIndex((one) => one.id === id)
      if (at >= 0) list.splice(at, 1)
      cleanup(chat)
    },

    /** Cancels a locally pending unsent item before dispatch (`chat.unqueue`). */
    cancel(chat: string, id: string): CancelResult<M> {
      const list = byChat.get(chat)
      if (!list) return { ok: false }
      const at = list.findIndex((one) => one.id === id)
      if (at < 0) return { ok: false }
      const item = list[at]!
      if (item.dispatched || item.cancelled) return { ok: false }
      item.cancelled = true
      const wasActive = item.active
      const moveSign = item.moveSign
      const wake = item.wake
      item.wake = undefined
      item.moveSign = undefined
      list.splice(at, 1)
      cleanup(chat)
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
        const wake = item.wake
        item.wake = undefined
        item.moveSign = undefined
        removed.push(item)
        wake?.()
      }
      if (kept.length > 0) byChat.set(chat, kept)
      else byChat.delete(chat)
      return removed
    },

    /** Reorders a locally pending unsent item (`chat.moveQueued`). */
    move(chat: string, id: string, direction: 'up' | 'down'): ReorderResult {
      const list = byChat.get(chat)
      if (!list) return { ok: false }
      const at = list.findIndex((one) => one.id === id && !one.dispatched && !one.cancelled)
      if (at < 0) return { ok: false }
      const target = direction === 'up' ? at - 1 : at + 1
      const orderOf = () => list.filter((one) => !one.dispatched && !one.cancelled).map((o) => o.id)
      if (target < 0 || target >= list.length) return { ok: true, changed: false, order: orderOf() }
      const current = list[at]!
      const other = list[target]!
      if (locked(current) || locked(other)) return { ok: true, changed: false, order: orderOf() }
      list[at] = other
      list[target] = current
      let yieldedSign: string | undefined
      const yieldOne = (one: PendingItem<M>) => {
        if (!one.active || !one.wake) return
        one.yielded = true
        yieldedSign = one.moveSign
        const wake = one.wake
        one.wake = undefined
        one.moveSign = undefined
        wake()
      }
      // If the front waiting item was swapped back, yield it so the new front runs first.
      if (direction === 'up') yieldOne(other)
      else yieldOne(current)
      return {
        ok: true,
        changed: true,
        order: orderOf(),
        ...(yieldedSign ? { yieldedSign } : {}),
      }
    },

    /**
     * Promotes any locally pending unsent item to the front so Send Now (`chat.queued` /
     * `chat.steer`) interrupts the active turn and sends this item next — even if it was
     * chained behind an earlier pending item.
     */
    promote(chat: string, id: string): ReorderResult {
      const list = byChat.get(chat)
      if (!list) return { ok: false }
      const at = list.findIndex((one) => one.id === id && !one.dispatched && !one.cancelled)
      if (at < 0) return { ok: false }
      const orderOf = () => list.filter((one) => !one.dispatched && !one.cancelled).map((o) => o.id)
      const item = list[at]!
      if (locked(item)) return { ok: true, changed: false, order: orderOf() }
      // Insert right after any locked in-flight item (normally index 0).
      let front = 0
      while (front < list.length && locked(list[front]!)) front += 1
      if (at <= front) return { ok: true, changed: false, order: orderOf() }
      const displaced = list[front]!
      list.splice(at, 1)
      list.splice(front, 0, item)
      let yieldedSign: string | undefined
      if (displaced.active && displaced.wake) {
        displaced.yielded = true
        yieldedSign = displaced.moveSign
        const wake = displaced.wake
        displaced.wake = undefined
        displaced.moveSign = undefined
        wake()
      }
      return {
        ok: true,
        changed: true,
        order: orderOf(),
        ...(yieldedSign ? { yieldedSign } : {}),
      }
    },

    /** Whether `chat` has any locally pending unsent item (or a specific `id`). */
    hasPending(chat: string, id?: string): boolean {
      const list = listOf(chat)
      if (id === undefined) return list.some((one) => !one.dispatched && !one.cancelled)
      return list.some((one) => one.id === id && !one.dispatched && !one.cancelled)
    },

    /** Locally pending unsent ids shown as queued, in delivery order. */
    queuedIds(chat: string): string[] {
      return listOf(chat)
        .filter((one) => !one.dispatched && !one.cancelled && one.queued)
        .map((one) => one.id)
    },

    /** All locally pending unsent ids for `chat`, in delivery order. */
    allIds(chat: string): string[] {
      return listOf(chat)
        .filter((one) => !one.dispatched && !one.cancelled)
        .map((one) => one.id)
    },

    /** Whether any remaining locally pending unsent item for `chat` requested a move. */
    hasMove(chat: string): boolean {
      return listOf(chat).some((one) => !one.dispatched && !one.cancelled && Boolean(one.move))
    },
  }
}
