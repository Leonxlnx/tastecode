/**
 * Everything that waits for you across the window's chats, as one list: open asks, open
 * questions and plans waiting for a go, oldest first. Read from the chat list the sidebar draws
 * (`ChatSummary.waiting`, engine/chat/waiting.ts), which changes when something starts or stops
 * waiting and never with streamed text: nothing here is on the per-delta path. A helper of a
 * chat's agent that waits is an item of that chat, one for each helper (`ChatWaiting.helper`).
 *
 * The words are kept together here: they are the owner's to change.
 */
import type { FleetJob, FleetState } from '@harness/contracts'
import type { ChatItem, ChatSummary, ChatWaiting } from '@yolren/contracts'
import { askIdOf } from '../../engine/chat/mirror'

export const WAITING_WORDS = {
  /** The page, its tab, its row in the sidebar and its palette entry. */
  title: 'Waiting',
  /** The page with nothing on it. */
  empty: 'Nothing waits for you.',
  /** What each kind is called on its row. */
  approval: 'Approval',
  question: 'Question',
  plan: 'Plan',
  /** A row's button that opens the item in its chat. */
  open: 'Open chat',
  /** A chat with no project. */
  noProject: 'No project',
} as const

export type WaitingEntry = {
  /** `<chat>:<item>`: unique across the window. */
  key: string
  chat: ChatSummary
  item: ChatWaiting
  /** Its place among its chat's asks (for an ask whose row is a step's own, chat/items.tsx). */
  nth: number
}

let lastChats: readonly ChatSummary[] | null = null
let lastList: WaitingEntry[] = []

/**
 * The list, for a chat list. The same array for the same chat list (the store keeps the list's
 * identity while nothing in it changes), so a page that draws it redraws only on a change.
 */
export function waitingOf(chats: readonly ChatSummary[]): WaitingEntry[] {
  if (chats === lastChats) return lastList
  const list: WaitingEntry[] = []
  const seen = new Set<string>()
  for (const chat of chats) {
    if (!chat.waiting || chat.kind) continue
    let asks = 0
    for (const item of chat.waiting) {
      const key = `${chat.id}:${item.id}`
      // Never twice, whatever the list says.
      if (seen.has(key)) continue
      seen.add(key)
      const own = item.kind === 'approval' && item.helper === undefined
      list.push({ key, chat, item, nth: own ? asks++ : 0 })
    }
  }
  list.sort((a, b) => a.item.since - b.item.since || a.key.localeCompare(b.key))
  lastChats = chats
  lastList = list
  return list
}

/**
 * The steps between devices that need a yes or a no here, oldest first (features/fleet): one that
 * another device asks to run on this one, or one of yours that asks before it is sent. A step
 * that waits for the other device's owner (`waiting`) is not yours to answer.
 */
export const fleetAsks = (fleet: FleetState | null): FleetJob[] =>
  (fleet?.jobs ?? [])
    .filter((job) => job.state === 'approval')
    .sort((a, b) => a.createdAt - b.createdAt || a.step - b.step)

/** How many things wait for you: in the chats and, where they are given, between devices. */
export const waitingCount = (chats: readonly ChatSummary[], fleet: FleetState | null = null) =>
  waitingOf(chats).length + fleetAsks(fleet).length

type Tool = Extract<ChatItem, { kind: 'tool' }>
type Question = Extract<ChatItem, { kind: 'question' }>
type Text = Extract<ChatItem, { kind: 'text' }>

/**
 * The chat's own row for an item, once the chat is read: the row its card is drawn on in the
 * chat (engine/chat/mirror.ts names them). An ask has a row of its own (`ask:<id>`) or takes the
 * row of the step it's about; then it is the nth asking row. A question is `q:<id>`. A plan is
 * the newest plan, with nothing said after it.
 */
export function rowOf(
  items: readonly ChatItem[],
  entry: Pick<WaitingEntry, 'item' | 'nth'>,
): Tool | Question | Text | undefined {
  const { item } = entry
  if (item.kind === 'question') {
    const row = items.find((one) => one.id === `q:${item.id}`)
    return row?.kind === 'question' && row.state === 'open' ? row : undefined
  }
  if (item.kind === 'approval') {
    const own = items.find((one) => one.id === `ask:${item.id}`)
    if (own?.kind === 'tool') return own.state === 'asking' ? own : undefined
    const byAsk = items.find(
      (one): one is Tool =>
        one.kind === 'tool' && one.state === 'asking' && askIdOf(one) === item.id,
    )
    if (byAsk) return byAsk
    const byId = items.find(
      (one): one is Tool =>
        one.kind === 'tool' &&
        one.state === 'asking' &&
        one.id === item.id &&
        askIdOf(one) === undefined,
    )
    if (byId) return byId
    // If any asking row carries ChatMirror's request id, wait for this request's own row
    // instead of pairing it with a different pending request by position.
    const hasTagged = items.some(
      (one) => one.kind === 'tool' && one.state === 'asking' && askIdOf(one) !== undefined,
    )
    if (hasTagged) return undefined
    const untagged = items.filter(
      (one): one is Tool =>
        one.kind === 'tool' && one.state === 'asking' && !one.id.startsWith('ask:'),
    )
    if (item.text) {
      const matched = untagged.filter((one) => one.detail === item.text || one.full === item.text)
      if (matched.length === 1) return matched[0]
    }
    const hasOwn = items.some(
      (one) => one.kind === 'tool' && one.state === 'asking' && one.id.startsWith('ask:'),
    )
    return hasOwn ? undefined : untagged[entry.nth]
  }
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const row = items[at]!
    if (row.kind === 'user') return undefined
    if (row.kind === 'text' && row.plan) return row
  }
  return undefined
}

/** What a helper asks, in the rows of its own conversation: the first that is still open. */
export const askedIn = (items: readonly ChatItem[]) =>
  items.find(
    (one): one is Tool | Question =>
      (one.kind === 'tool' && one.state === 'asking') ||
      (one.kind === 'question' && one.state === 'open'),
  )
