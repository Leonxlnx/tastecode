/**
 * A chat as the sidebar lists it, from the server's session (it comes inside its project in
 * `projects.list`) and from what has happened in it since that list was read.
 */
import type { ChatEnding, ChatKind, ChatState, ChatSummary, ChatWaiting } from '@yolren/contracts'
import type { DomainEvent } from '../core/dev'
import { sourceId } from '../core/sources'
import { activityField } from '../shell/activity'
import { backgroundField, holds } from '../shell/background'
import type { ServerProject, ServerSession } from '../core/types'

/** What a chat's events have said since the list was last read. */
export type Live = {
  running: boolean
  /** A message of yours is on its way and no turn has started for it yet: the agent may be
      starting (seconds, on a chat's first message after the app starts). It counts as
      working, so the working line and Stop show from the moment it's sent. */
  starting: boolean
  /** Stop was pressed: the chat is at rest at once. Its turn has not ended on the server yet, or,
      where a message of yours was on its way, is stopped as soon as it starts (service.ts). */
  stopping: boolean
  failed: boolean
  /** Asks and questions waiting for you. */
  approvals: Set<string>
  inputs: Set<string>
  /** How many lists the server had sent (`ProjectsStore.heard`) when an event last changed
      this: a list shown that came after it is newer, one that came before is not. */
  heard?: number
  /** When a turn last started or ended in this chat, until the server's list catches up. */
  updated?: number
}

/** App asks (`app-ask-`) intentionally outlive their turn until explicitly resolved. */
export const isAppAsk = (id: string) => id.startsWith('app-ask-')

const clearTurnApprovals = (approvals: Set<string>) => {
  for (const id of [...approvals]) if (!isAppAsk(id)) approvals.delete(id)
}

const blank = (): Live => ({
  running: false,
  starting: false,
  stopping: false,
  failed: false,
  approvals: new Set(),
  inputs: new Set(),
})

/** A chat's note begun anew after a reconnect, when pushes may have been missed: an ask noted
    before may be long answered. Kept is what no list of the server says: a message of yours on
    its way, or stopped on its way. */
export const renewed = (live: Live | undefined, running = false): Live => ({
  ...blank(),
  running,
  starting: live?.starting === true,
  stopping: live?.stopping === true,
  ...(live?.updated !== undefined ? { updated: live.updated } : {}),
})

/** Whether an event marks new turn activity that advances a chat's sidebar time. */
export const touchesActivity = (event: DomainEvent): boolean =>
  event.type === 'turn.started' || event.type === 'turn.completed' || event.type === 'thread.error'

/** Whether an event says by itself how its chat stands: not one that ends an ask, which says
    nothing about a turn. */
export const saysState = (event: DomainEvent): boolean =>
  event.type === 'turn.started' ||
  event.type === 'turn.completed' ||
  event.type === 'thread.error' ||
  event.type === 'approval.requested' ||
  event.type === 'user_input.requested'

/**
 * Notes an event for the sidebar. Returns the chat's state as changed by it, or undefined
 * for an event that says nothing about it (most: text, tools). `ended`: a turn just ended.
 */
export function track(
  lives: Map<string, Live>,
  threadId: string,
  event: DomainEvent,
  at = Date.now(),
): { ended: boolean } | undefined {
  let live = lives.get(threadId)
  const get = () => {
    if (!live) lives.set(threadId, (live = blank()))
    return live
  }
  switch (event.type) {
    case 'turn.started':
      Object.assign(get(), { running: true, starting: false, failed: false, updated: at })
      return { ended: false }
    case 'turn.completed': {
      const now = get()
      now.running = false
      now.starting = false
      now.stopping = false
      now.failed = event.status === 'failed'
      now.updated = at
      // The turn's own asks went with it; app asks (`app-ask-`) and questions outlive the turn.
      clearTurnApprovals(now.approvals)
      return { ended: true }
    }
    case 'thread.error': {
      const now = get()
      const was = now.running
      now.running = false
      now.starting = false
      now.stopping = false
      now.failed = true
      now.updated = at
      clearTurnApprovals(now.approvals)
      now.inputs.clear()
      return { ended: was }
    }
    case 'approval.requested':
      get().approvals.add(event.request.id)
      return { ended: false }
    case 'approval.resolved':
      return live?.approvals.delete(event.id) ? { ended: false } : undefined
    case 'user_input.requested':
      get().inputs.add(event.request.id)
      return { ended: false }
    case 'user_input.resolved':
      return live?.inputs.delete(event.id) ? { ended: false } : undefined
    default:
      return undefined
  }
}

/** The last ask of a chat nothing is noted for is answered: it was there before this window, so
    only the server's list says the chat waits, and no new list comes for an answer. Its turn goes
    on. */
export function answered(lives: Map<string, Live>, threadId: string): { ended: boolean } {
  lives.set(threadId, { ...blank(), running: true })
  return { ended: false }
}

const asks = (live: Live) => live.approvals.size > 0 || live.inputs.size > 0

/** Whether what's noted for a chat says nothing the server's own list doesn't. */
export const atRest = (live: Live) =>
  !live.running && !live.starting && !live.stopping && !asks(live)

/** A message of yours is on its way to a chat (`on`), or no longer (the turn started, it
    waits in the queue, or it wasn't sent). Whether the chat's state changed. */
export function sending(lives: Map<string, Live>, threadId: string, on: boolean): boolean {
  const live = lives.get(threadId)
  if ((live?.starting ?? false) === on) return false
  if (live) live.starting = on
  else lives.set(threadId, { ...blank(), starting: true })
  return true
}

/** Stop was pressed for a message on its way (on: the chat is at rest from now, and a turn
    that starts for it doesn't count), or that Stop is done with. Whether the state changed. */
export function stopping(lives: Map<string, Live>, threadId: string, on: boolean): boolean {
  const live = lives.get(threadId) ?? blank()
  lives.set(threadId, live)
  if (live.stopping === on && !(on && live.starting)) return false
  live.stopping = on
  if (on) live.starting = false
  return true
}

/**
 * idle, running, waiting (it needs you) or failed. What has happened since the list was read
 * comes first, in the classic client's order (a failure, then what waits for you, then
 * running); otherwise the server's own status for the chat.
 */
export function stateOf(session: ServerSession, live: Live | undefined): ChatState {
  if (live) {
    // What a stopped turn still asks goes with it; the app's own asks stay.
    if (live.stopping ? [...live.approvals].some(isAppAsk) : asks(live)) return 'waiting'
    if (!live.stopping && (live.running || live.starting)) return 'running'
    if (live.failed) return 'failed'
    return 'idle'
  }
  switch (session.status) {
    case 'starting':
    case 'working':
      return 'running'
    case 'approval':
    case 'input':
      return 'waiting'
    case 'failed':
      return 'failed'
    // Messages wait, but no turn runs: after a Stop the server holds them until the user
    // sends again (the classic client showed such a chat with no Stop, its queue held).
    case 'queued':
    case 'ready':
    case 'idle':
      return 'idle'
    default:
      return session.running || session.runningElsewhere ? 'running' : 'idle'
  }
}

/**
 * Whether a chat's agent has its program in use now, so that its files must stay as they are: a turn
 * is under way (also one that waits for you, or that Stop has yet to end), or work goes on after it.
 */
export function atWork(session: ServerSession, live: Live | undefined, now = Date.now()): boolean {
  const state = stateOf(session, live)
  return (
    state === 'running' ||
    state === 'waiting' ||
    live?.stopping === true ||
    holds(session.background, now)
  )
}

export function summaryOf(
  project: ServerProject,
  session: ServerSession,
  more: {
    id: string
    live: Live | undefined
    unread: boolean
    kind: ChatKind | undefined
    /** Put away: listed under Archived (places.ts says which are). */
    archived: boolean
    /** Put away until then (places.ts). */
    snoozed?: number
    /** How its last turn ended (endings.ts). */
    ended?: ChatEnding
    /** What waits for you in it (waiting.ts). */
    waiting?: ChatWaiting[]
    /** The other chats that change files in its folder, by their ids in the window. */
    beside?: string[]
    /** Latest live turn timestamp tracked separately from transient running state. */
    updated?: number
    now?: number
  },
): ChatSummary {
  // A chat with no project works in a folder the server made for it: no folder of its own
  // to the window, with that one as where its files are.
  const alone = project.chat === true
  const baseUpdated = session.lastActiveAt ?? session.createdAt
  const updated = Math.max(
    baseUpdated,
    more.updated ?? baseUpdated,
    more.live?.updated ?? baseUpdated,
  )
  return {
    id: more.id,
    title: session.title,
    cwd: alone ? '' : project.path,
    ...(session.worktreeBranch ? { branch: session.worktreeBranch } : {}),
    // Its own checkout, or the one of the chat it was started beside: where its files, changes
    // and terminals are, not the project folder.
    ...(session.worktreePath ? { checkout: session.worktreePath } : {}),
    agent: sourceId(session),
    created: session.createdAt,
    updated,
    state: stateOf(session, more.live),
    ...activityField(session, more.live),
    unread: more.unread || session.unread === true || (!more.live && session.status === 'ready'),
    // What has happened since the list was read comes first, as for the state.
    ...(session.stopped === true && !more.live ? { stopped: true } : {}),
    ...(session.goesOnSoon === true && !more.live ? { goesOnSoon: true } : {}),
    ...backgroundField(session.background, more.now ?? Date.now()),
    ...(session.lostBackground ? { lost: session.lostBackground } : {}),
    ...(more.beside?.length ? { beside: more.beside } : {}),
    ...(more.kind ? { kind: more.kind } : {}),
    ...(more.ended ? { ended: more.ended } : {}),
    ...(alone ? { work: project.path } : {}),
    // The server keeps a chat's pin, so every client shows it.
    pinned: session.pinned === true,
    ...(session.pinOrder ? { pinOrder: session.pinOrder } : {}),
    archived: more.archived,
    ...(more.snoozed === undefined ? {} : { snoozed: more.snoozed }),
    ...(more.waiting ? { waiting: more.waiting } : {}),
    ...(session.lastSaid ? { said: session.lastSaid } : {}),
  }
}
