import {
  PING_MAX,
  PRODUCT_NAME,
  UNTIL_PROMPT_PREFIX,
  type ApprovalRequest,
  type DomainEvent,
  type PingOutcome,
  type PingWhy,
} from '@harness/contracts'

/**
 * An agent pings its person: one short line that becomes a notification named by the chat. It
 * comes from the app's own tool (`ping_user`, agent-tools-mcp.ts) or from a tool of the agent's
 * own that its adapter says means the same (`AgentSession.onPing`); both pass through here, so an
 * agent that uses both calls nobody twice.
 *
 * However an agent behaves, a chat's pings come at most one in PING_EVERY_MS. One that comes
 * sooner waits for its time, and a newer one takes its place.
 */

export const PING_EVERY_MS = 60_000

export type Ping = { message: string; why: PingWhy }

/** What the agent is told: whether the person can see it now, and a line about it. */
export type PingAnswer = { outcome: PingOutcome | 'later' | 'repeated'; note: string }

const NOTES = {
  shown: 'The user has it on their screen as a notification.',
  window: `Shown inside ${PRODUCT_NAME}: its window is in front, on another chat.`,
  listed:
    'Not on the screen: the user’s system holds notifications back (Do not disturb) and only put it in its list. They may not see it soon.',
  waiting:
    'Not on the screen yet: notifications wait while an agent uses the computer. It shows once that ends.',
  sent: 'Handed to the user’s system, which does not say whether it showed it.',
  watching: 'Not sent: the user is looking at this chat right now. Say it here.',
  off: 'Not sent: the user has these notifications off in Settings. Say it in the chat.',
  muted: 'Not sent: the user muted this chat. Say it in the chat.',
  blocked: `Not sent: the user’s system blocks notifications from ${PRODUCT_NAME}. Say it in the chat.`,
  failed: 'Not sent: the notification did not go out. Say it in the chat.',
} satisfies Record<PingOutcome, string>

/** These reached the system or the window: the next one of the chat has to wait its time. */
const WENT_OUT: ReadonlySet<PingOutcome> = new Set([
  'shown',
  'window',
  'listed',
  'waiting',
  'sent',
  'blocked',
])

/** The tags some Linux desktops draw in a notification: a link or a picture there is no plain word. */
const TAGS = /<\/?(?:a|b|br|code|div|em|font|i|img|li|p|pre|s|span|strong|u|ul)(?:\s[^<>]*)?\/?>/gi

function withoutTags(text: string): string {
  const plain = text.replace(TAGS, (tag) => (/^<\/?(?:br|div|li|p|ul)/i.test(tag) ? ' ' : ''))
  // One taken out of another can leave a third.
  return plain === text ? text : withoutTags(plain)
}

/** A ping as plain words on one line, no longer than a notification shows. Nothing: it says none. */
export function pingWords(message: string): string {
  const line = withoutTags(message.slice(0, 4_000))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    // Marks that turn the direction of text could make it read as something else.
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
  // Only marks nobody sees would be an empty notification.
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(line)) return ''
  if (line.length <= PING_MAX) return line
  const cut = line.slice(0, PING_MAX - 1)
  const space = cut.lastIndexOf(' ')
  // Whole words, and never half of a surrogate pair.
  const whole = space > PING_MAX / 2 ? cut.slice(0, space) : cut
  return `${whole.replace(/[\uD800-\uDBFF]$/, '').replace(/[\s,;:]+$/, '')}…`
}

/** The app's own tools that need no yes, in each form an engine names them. */
const UNASKED_TOOL = /^(?:mcp__tastecode__|tastecode[._])(?:ping_user|remember)$/

/** Whether an agent asks for a yes nobody has to give: to a ping the person would be called to
    say they may be, and `remember` keeps only what the person just said themselves. An ask
    with a `path` is about that, and its reason may be the agent's own words (a plan). */
export const needsNoYes = (request: ApprovalRequest): boolean =>
  request.kind === 'permissions' &&
  request.path === undefined &&
  UNASKED_TOOL.test((request.reason ?? '').split('\n', 1)[0]!.trim())

type Chat = {
  /** What went out last, and when. */
  text: string
  at: number
  next?: { text: string; why: PingWhy; timer: NodeJS.Timeout } | undefined
}

export class Pings {
  readonly #chats = new Map<string, Chat>()
  readonly #deliver: (
    threadId: string,
    ping: { text: string; why: PingWhy },
  ) => Promise<PingOutcome>

  constructor(
    deliver: (threadId: string, ping: { text: string; why: PingWhy }) => Promise<PingOutcome>,
  ) {
    this.#deliver = deliver
  }

  /** `message` has words in it (`pingWords`); a window that can't be reached is thrown on. */
  async ping(threadId: string, { message, why }: Ping): Promise<PingAnswer> {
    const text = pingWords(message)
    const before = this.#chats.get(threadId)
    const left = before ? before.at + PING_EVERY_MS - Date.now() : 0
    if (before && left > 0) {
      if ((before.next?.text ?? before.text) === text)
        return {
          outcome: 'repeated',
          note: 'Not sent again: you just pinged the user with the same words.',
        }
      clearTimeout(before.next?.timer)
      const timer = setTimeout(() => {
        before.next = undefined
        void this.#send(threadId, text, why).catch(() => undefined)
      }, left)
      timer.unref?.()
      before.next = { text, why, timer }
      return {
        outcome: 'later',
        note: `Not sent yet: at most one ping a minute. It goes out in ${Math.ceil(left / 1000)} s, unless the user writes, answers or stops you here first.`,
      }
    }
    const outcome = await this.#send(threadId, text, why)
    return { outcome, note: NOTES[outcome] }
  }

  /**
   * Each event of a chat. Once its person was there, a ping that still waits is old: they wrote
   * (then the next one may go at once), pressed Stop, or answered a question. What the app sends
   * on by itself (a chat that works until a check passes) is no word of theirs.
   */
  heard(threadId: string, event: DomainEvent): void {
    const wrote =
      event.type === 'item.completed' &&
      event.item.role === 'user' &&
      !event.item.id.startsWith(UNTIL_PROMPT_PREFIX)
    const there =
      (event.type === 'turn.completed' && event.stoppedByUser) ||
      (event.type === 'user_input.resolved' && !event.by)
    if (!wrote && !there) return
    const chat = this.#chats.get(threadId)
    if (!chat) return
    clearTimeout(chat.next?.timer)
    chat.next = undefined
    if (wrote) this.#chats.delete(threadId)
  }

  close(): void {
    for (const { next } of this.#chats.values()) clearTimeout(next?.timer)
    this.#chats.clear()
  }

  async #send(threadId: string, text: string, why: PingWhy): Promise<PingOutcome> {
    const now = Date.now()
    for (const [id, chat] of this.#chats)
      if (!chat.next && now - chat.at >= PING_EVERY_MS) this.#chats.delete(id)
    // Counted from before it is out: a second call meanwhile waits too.
    const chat: Chat = { text, at: now }
    this.#chats.set(threadId, chat)
    let outcome: PingOutcome | undefined
    try {
      outcome = await this.#deliver(threadId, { text, why })
      return outcome
    } finally {
      if ((!outcome || !WENT_OUT.has(outcome)) && !chat.next && this.#chats.get(threadId) === chat)
        this.#chats.delete(threadId)
    }
  }
}
