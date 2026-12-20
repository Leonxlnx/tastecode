/**
 * New chats whose start the server refused, kept on this machine so that they outlive the
 * window: the server never had them, so after a restart nothing else knows them. Each comes
 * back in the list marked failed, with why above its box; the words that were not sent are kept
 * as the chat box's draft (features/answers/drafts.ts), so they are back in its box, and sending
 * again starts it anew. A chat goes from here once it starts, or is deleted.
 *
 * Kept under `tastecode.ui.failedStarts` as `[{ summary, setup, why }]`, the newest last.
 */
import type { ChatSetup, ChatSummary } from '@yolren/contracts'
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
}

function isFailedStart(value: unknown): value is FailedStart {
  if (!value || typeof value !== 'object') return false
  const { summary, setup, why } = value as Partial<Record<keyof FailedStart, unknown>>
  if (!summary || typeof summary !== 'object' || !setup || typeof setup !== 'object') return false
  const row = summary as Partial<ChatSummary>
  return (
    typeof why === 'string' &&
    typeof row.id === 'string' &&
    typeof row.title === 'string' &&
    typeof row.cwd === 'string' &&
    typeof row.agent === 'string' &&
    typeof row.created === 'number' &&
    typeof row.updated === 'number' &&
    typeof (setup as Partial<ChatSetup>).agent === 'string'
  )
}

export function keptFailedStarts(kept: Kept) {
  function read(): FailedStart[] {
    try {
      const saved: unknown = JSON.parse(kept.getItem(KEY) ?? '[]')
      return Array.isArray(saved) ? saved.filter(isFailedStart) : []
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
      write([...read().filter((was) => was.summary.id !== one.summary.id), one])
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
