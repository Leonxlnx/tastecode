/**
 * Comments on lines of a chat's changes, collected as a pending review and sent to the chat as
 * one message (Changes, panel/Changes.tsx, draws them under their lines; Review.tsx).
 *
 * Kept per chat the way a chat box's unsent draft is (features/drafts/per-chat.ts), under
 * `yolren.review`: `{ [chat]: { comments, at } }`. So a pending review is there again when you
 * come back to the chat, in this window or another, and after a restart.
 *
 * The message is plain text any agent reads the same way: each comment's `file:line`, the lines
 * it is about quoted with their diff sign, then what you wrote. Nothing in it depends on the
 * chat's agent.
 */
import { useSyncExternalStore } from 'react'
import { perChat } from '../drafts/per-chat'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** A line of a diff as Changes draws it: added, removed or unchanged, with its number (the
    new file's, or the old file's for a removed line). */
export type Quoted = { kind: 'add' | 'del' | 'ctx'; n: number; text: string }

export type LineComment = {
  id: string
  /** The file, as Changes lists it. */
  file: string
  /** The lines it is about, first to last, as they read when it was made. */
  lines: Quoted[]
  text: string
  at: number
}

type Review = { comments: LineComment[]; at: number }

const KEY = 'yolren.review'
/** At most this many chats keep a pending review (the oldest go first). */
const MOST = 100
/** A comment longer than this is kept up to it. */
const LONGEST = 20_000
/** At most this many lines of a range are quoted in the message. */
export const QUOTED = 12

const KINDS = new Set(['add', 'del', 'ctx'])

function quotedOf(raw: unknown): Quoted | null {
  const { kind, n, text } = (raw ?? {}) as { kind?: unknown; n?: unknown; text?: unknown }
  if (typeof kind !== 'string' || !KINDS.has(kind)) return null
  if (typeof n !== 'number' || typeof text !== 'string') return null
  return { kind: kind as Quoted['kind'], n, text }
}

function commentOf(raw: unknown): LineComment | null {
  const { id, file, lines, text, at } = (raw ?? {}) as Record<string, unknown>
  if (typeof id !== 'string' || typeof file !== 'string' || !file) return null
  if (typeof text !== 'string' || !text.trim() || typeof at !== 'number') return null
  if (!Array.isArray(lines)) return null
  const quoted = lines.map(quotedOf)
  if (quoted.length === 0 || quoted.some((one) => !one)) return null
  return { id, file, lines: quoted as Quoted[], text, at }
}

const store = perChat<Review>(
  KEY,
  (raw) => {
    const { comments, at } = (raw ?? {}) as { comments?: unknown; at?: unknown }
    if (!Array.isArray(comments) || typeof at !== 'number') return null
    const kept = comments.map(commentOf).filter((one): one is LineComment => one !== null)
    return kept.length > 0 ? { comments: kept, at } : null
  },
  MOST,
)

const NONE: readonly LineComment[] = []
let cache: Record<string, Review> | null = null
const listeners = new Set<() => void>()

const all = () => (cache ??= store.read())

function tell() {
  for (const listener of listeners) listener()
}

function put(chat: string, comments: LineComment[]) {
  const next = { ...all() }
  if (comments.length > 0) next[chat] = { comments, at: Date.now() }
  else delete next[chat]
  cache = next
  store.write(next)
  tell()
}

// Another window changed a review: read them again.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY && e.key !== null) return
  cache = null
  tell()
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** A chat's pending review, oldest comment first. */
export const reviewOf = (chat: string | null): readonly LineComment[] =>
  (chat && all()[chat]?.comments) || NONE

export const useReview = (chat: string | null) =>
  useSyncExternalStore(subscribe, () => reviewOf(chat))

/** Adds a comment to a chat's pending review; returns its id. */
export function addComment(chat: string, file: string, lines: Quoted[], text: string) {
  const id = crypto.randomUUID()
  const comment = { id, file, lines, text: text.slice(0, LONGEST), at: Date.now() }
  put(chat, [...reviewOf(chat), comment])
  return id
}

/** Changes what a comment says; an empty one is removed. */
export function changeComment(chat: string, id: string, text: string) {
  if (!text.trim()) return removeComment(chat, id)
  put(
    chat,
    reviewOf(chat).map((one) => (one.id === id ? { ...one, text: text.slice(0, LONGEST) } : one)),
  )
}

export function removeComment(chat: string, id: string) {
  put(
    chat,
    reviewOf(chat).filter((one) => one.id !== id),
  )
}

export function clearReview(chat: string) {
  put(chat, [])
}

/**
 * The comments on files Changes no longer lists (the file was committed or its change undone):
 * they have no diff to sit under, yet are still counted and sent. Oldest first.
 */
export function leftOf(comments: readonly LineComment[], files: readonly string[]) {
  const listed = new Set(files)
  return comments.filter((one) => !listed.has(one.file))
}

/** Where a line sits: a removed line by the old file's number, any other by the new file's. */
export const lineKey = (line: Pick<Quoted, 'kind' | 'n'>) =>
  `${line.kind === 'del' ? 'o' : 'n'}${line.n}`

/**
 * The numbers a range of lines goes by: the new file's when it takes in a line that is still
 * there, else (only removed lines) the old file's, with `removed` set.
 */
export function spanOf(lines: readonly Quoted[]) {
  const kept = lines.filter((line) => line.kind !== 'del')
  const counted = kept.length > 0 ? kept : lines
  return {
    first: Math.min(...counted.map((line) => line.n)),
    last: Math.max(...counted.map((line) => line.n)),
    removed: kept.length === 0,
  }
}

/** Where a comment is, as `file:line` or `file:first-last`, "(removed)" after old numbers. */
export function placeOf(comment: Pick<LineComment, 'file' | 'lines'>) {
  const { first, last, removed } = spanOf(comment.lines)
  const span = first === last ? `${first}` : `${first}-${last}`
  return `${comment.file}:${span}${removed ? ' (removed)' : ''}`
}

const SIGN: Record<Quoted['kind'], string> = { add: '+', del: '-', ctx: ' ' }

/** One message with every comment of a review, in file order, top to bottom in each file. */
export function reviewMessage(comments: readonly LineComment[]) {
  const sorted = [...comments].sort(
    (a, b) =>
      a.file.localeCompare(b.file) || spanOf(a.lines).first - spanOf(b.lines).first || a.at - b.at,
  )
  const parts = sorted.map((comment) => {
    const shown = comment.lines.slice(0, QUOTED)
    const quote = shown.map((line) => `> ${SIGN[line.kind]} ${line.text}`.trimEnd())
    const more = comment.lines.length - shown.length
    if (more > 0) quote.push(`> … ${more} more ${more === 1 ? 'line' : 'lines'}`)
    return [placeOf(comment), ...quote, comment.text.trim()].join('\n')
  })
  const intro =
    comments.length === 1
      ? 'Address my comment on these changes:'
      : `Address my ${comments.length} comments on these changes, one by one:`
  return [intro, ...parts].join('\n\n')
}
