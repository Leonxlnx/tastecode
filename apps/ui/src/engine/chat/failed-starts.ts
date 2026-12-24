/**
 * New chats whose start the server refused, kept on this machine so that they outlive the
 * window: the server never had them, so after a restart nothing else knows them. Each comes
 * back in the list marked failed, with why above its box; the words that were not sent are kept
 * as the chat box's draft (features/answers/drafts.ts), so they are back in its box, and sending
 * again starts it anew. Its start options (`where`, `from`, `account`) stay with it so a retry
 * after a restart still isolates into a worktree, carries on the earlier chat, or uses the
 * chosen account. A chat goes from here once it starts, or is deleted.
 *
 * Kept under `tastecode.ui.failedStarts` as `[{ summary, setup, why, where?, from?, account? }]`,
 * the newest last.
 */
import type { ChatSetup, ChatSummary, ChatWhere } from '@yolren/contracts'
import type { Kept } from '../core/types'

const KEY = 'tastecode.ui.failedStarts'
/** The most kept: the newest stay. */
const MOST = 50

export type FailedStart = {
  /** Its row as the list showed it, `state: 'failed'`. */
  summary: ChatSummary
  /** The setup it was sent with, for the chat's own info until it is sent again. */
  setup: ChatSetup
  /** Why it was not started, said above its box. */
  why: string
  /** Where it was meant to start (a private checkout, and its base branch). */
  where?: ChatWhere
  /** The earlier chat it was meant to carry on (`chat.send`'s `from`). */
  from?: string
  /** The account it was meant to start as (`chat.send`'s `account`). */
  account?: string
}

/** Validates and normalizes an optional `ChatWhere` read from storage. */
export function sanitizeWhere(value: unknown): ChatWhere | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<Record<keyof ChatWhere, unknown>>
  const isolate = typeof raw.isolate === 'boolean' ? raw.isolate : undefined
  const base = typeof raw.base === 'string' && raw.base.trim() ? raw.base : undefined
  if (isolate === undefined && base === undefined) return undefined
  return {
    ...(isolate === undefined ? {} : { isolate }),
    ...(base === undefined ? {} : { base }),
  }
}

function parseFailedStart(value: unknown): FailedStart | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { summary, setup, why, where, from, account } = value as Partial<
    Record<keyof FailedStart, unknown>
  >
  if (!summary || typeof summary !== 'object' || !setup || typeof setup !== 'object')
    return undefined
  const row = summary as Partial<ChatSummary>
  if (
    typeof why !== 'string' ||
    typeof row.id !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.cwd !== 'string' ||
    typeof row.agent !== 'string' ||
    typeof row.created !== 'number' ||
    typeof row.updated !== 'number' ||
    typeof (setup as Partial<ChatSetup>).agent !== 'string'
  )
    return undefined
  const cleanWhere = sanitizeWhere(where)
  const cleanFrom = typeof from === 'string' && from ? from : undefined
  const cleanAccount = typeof account === 'string' && account ? account : undefined
  return {
    summary: summary as ChatSummary,
    setup: setup as ChatSetup,
    why,
    ...(cleanWhere ? { where: cleanWhere } : {}),
    ...(cleanFrom ? { from: cleanFrom } : {}),
    ...(cleanAccount ? { account: cleanAccount } : {}),
  }
}

export function keptFailedStarts(kept: Kept) {
  function read(): FailedStart[] {
    try {
      const saved: unknown = JSON.parse(kept.getItem(KEY) ?? '[]')
      if (!Array.isArray(saved)) return []
      const out: FailedStart[] = []
      for (const item of saved) {
        const parsed = parseFailedStart(item)
        if (parsed) out.push(parsed)
      }
      return out
    } catch {
      return []
    }
  }

  function write(list: FailedStart[]) {
    try {
      kept.setItem(KEY, JSON.stringify(list.slice(-MOST)))
    } catch {
      // Storage full or off: it lives as long as the window does.
    }
  }

  return {
    /** Every one kept, the oldest first, each `state: 'failed'`. */
    all(): FailedStart[] {
      return read().map((one) => ({ ...one, summary: { ...one.summary, state: 'failed' } }))
    },
    keep(one: FailedStart) {
      const normalized = parseFailedStart(one)
      if (!normalized) return
      write([...read().filter((was) => was.summary.id !== normalized.summary.id), normalized])
    },
    /** Its title changed in the list. */
    retitle(id: string, title: string) {
      const list = read()
      const one = list.find((was) => was.summary.id === id)
      if (!one) return
      one.summary = { ...one.summary, title }
      write(list)
    },
    forget(id: string) {
      const list = read()
      const left = list.filter((was) => was.summary.id !== id)
      if (left.length !== list.length) write(left)
    },
  }
}
