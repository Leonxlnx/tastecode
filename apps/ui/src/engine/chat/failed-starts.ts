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
import { isRecord, isString } from '../lib/fast-validation'

const KEY = 'tastecode.ui.failedStarts'
/** The most kept: the newest stay. */
const MOST = 50

/** The outbox and failed chat starts keep the same options for a retry. */
export type SavedStart = {
  /** Its row as the list showed it, `state: 'failed'`. */
  summary: ChatSummary
  /** Where it was meant to start (a private checkout, and its base branch). */
  where?: ChatWhere
  /** The earlier chat it was meant to carry on (`chat.send`'s `from`). */
  from?: string
  /** The account it was meant to start as (`chat.send`'s `account`). */
  account?: string
  /** Its title is a name given to it, not its first words: no other takes its place. */
  named?: true
}

export type FailedStart = SavedStart & {
  /** The setup it was sent with, for the chat's own info until it is sent again. */
  setup: ChatSetup
  /** Why it was not started, said above its box. */
  why: string
}

/** Validates and normalizes an optional `ChatWhere` read from storage. */
export function sanitizeWhere(value: unknown): ChatWhere | undefined {
  if (!isRecord(value)) return undefined
  const { isolate, base } = value
  const where: ChatWhere = {}
  if (typeof isolate === 'boolean') where.isolate = isolate
  if (isString(base) && base.trim()) where.base = base
  return where.isolate !== undefined || where.base !== undefined ? where : undefined
}

export function parseSavedStart(value: unknown): SavedStart | undefined {
  if (!isRecord(value)) return undefined
  const { summary, from, account } = value
  if (
    !isRecord(summary) ||
    !isString(summary.id) ||
    !isString(summary.title) ||
    !isString(summary.cwd) ||
    !isString(summary.agent) ||
    typeof summary.created !== 'number' ||
    typeof summary.updated !== 'number'
  )
    return undefined
  const where = sanitizeWhere(value.where)
  return {
    summary: summary as ChatSummary,
    ...(where ? { where } : {}),
    ...(isString(from) && from ? { from } : {}),
    ...(isString(account) && account ? { account } : {}),
    ...(value.named === true ? { named: true } : {}),
  }
}

function parseFailedStart(value: unknown): FailedStart | undefined {
  if (!isRecord(value)) return undefined
  const { setup, why } = value
  if (!isString(why) || !isRecord(setup) || !isString(setup.agent)) return undefined
  const start = parseSavedStart(value)
  return start && { ...start, setup: setup as ChatSetup, why }
}

export function keptFailedStarts(kept: Kept) {
  function read(): FailedStart[] {
    try {
      const saved: unknown = JSON.parse(kept.getItem(KEY) ?? '[]')
      return Array.isArray(saved)
        ? saved.map(parseFailedStart).filter((one) => one !== undefined)
        : []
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
    /** Every one kept, the oldest first, each `state: 'failed'`, or `idle` where it was stopped. */
    all(): FailedStart[] {
      return read().map((one) => {
        const state = one.summary.state === 'idle' ? 'idle' : 'failed'
        return { ...one, summary: { ...one.summary, state } }
      })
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
      one.named = true
      write(list)
    },
    forget(id: string) {
      const list = read()
      const left = list.filter((was) => was.summary.id !== id)
      if (left.length !== list.length) write(left)
    },
  }
}
