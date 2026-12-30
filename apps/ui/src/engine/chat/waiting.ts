/**
 * What waits for you in every chat (`ChatSummary.waiting`): the open asks, the open questions,
 * and a plan waiting for a go. The overview of all of them (features/waiting) reads it from the
 * chat list, so it is the same list in every place that shows it.
 *
 * It follows the same rules as the chat itself (mirror.ts) and the sidebar's state (summary.ts):
 * an ask ends when it is resolved, or with its turn; a question when it is resolved, or when the
 * chat fails; a plan when its chat starts another turn. The server sends every chat's events to
 * every client, so an answer given in the chat, in another window or on the phone ends the item
 * here as well.
 *
 * Streamed text never comes here: the service hands over every event but `item.delta`. A chat's
 * list changes only when one of these events changes what waits in it.
 *
 * What waited before this window started is read from the chat's newest page of history
 * (`read`), for the chats the server lists as waiting on an ask or a question, and for the chats
 * this window last saw with a plan waiting (kept between runs: the server's list doesn't say
 * that a plan waits).
 *
 * A helper of the chat's agent that waits counts for the chat too: its question is in a hidden
 * chat of its own, which no list has, and the chat's row of its call says that it waits
 * (`Subagent.attention`). It is one item a helper, whatever its agent does meanwhile, and ends
 * when that row says so. One not started yet asks in the chat itself, which is an ask as any.
 * It stays over a reconnect until the server's word on it is here: gone for a moment and back,
 * it would be told as if it had asked again.
 *
 * Every agent and API connection counts the same: only the chat's events are read.
 */
import type { ChatWaiting } from '@yolren/contracts'
import type { ApprovalRequest, DomainEvent, Subagent, UserInputRequest } from '../core/dev'
import type { Kept } from '../core/types'
import { askedTool, commandWords, describe, oneLine, shown } from './items'

/** Where the chats that had a plan waiting are kept between runs. */
export const PLANS_KEY = 'yolren.waiting.plans'
/** The most of a line shown for an item. */
const LINE_MAX = 160
/** The longest command that may be answered from its one line alone (`ChatWaiting.whole`), and
    what such a command is written with: letters every eye reads the same. */
const WHOLE_MAX = 90
/** What a command is written with: letters every eye reads the same. */
const PLAIN = /^[\x20-\x7e]+$/
/** App asks (`app-ask-`) intentionally outlive their turn until explicitly resolved. */
const isAppAsk = (id: string) => id.startsWith('app-ask-')

type Waits = {
  asks: Map<string, ChatWaiting>
  questions: Map<string, ChatWaiting>
  /** By the row of each helper's call. */
  helpers: Map<string, ChatWaiting>
  /** Those of them from before a reconnect that nothing was heard of since. */
  carried?: Set<string> | undefined
  plan?: ChatWaiting | undefined
  /** A plan turn under way, and the first line of its plan so far: the plan's own item, else its
      last words (as the chat takes them, mirror.ts). */
  planning?: { turn: string; text: string; own?: boolean } | undefined
  /** The list handed out, while nothing changed. */
  list?: ChatWaiting[] | undefined
}

export type Waiting = {
  /** Takes in one of a chat's events (never `item.delta`). Whether what waits in it changed. */
  heard(threadId: string, event: DomainEvent): boolean
  /** Takes in a chat's newest page of history, read after the fact. `ended`: the ids of the
      asks and questions that ended while it was read (they stay ended). */
  read(threadId: string, events: readonly DomainEvent[], ended: ReadonlySet<string>): boolean
  /** Takes in the server's list of a chat's helpers, read after the fact. `heard`: those whose
      row came while it was read, which is newer. One kept over a reconnect that is not on it
      goes. Whether what waits in it changed. */
  readHelpers(
    threadId: string,
    helpers: readonly { itemId: string; subagent: Subagent }[],
    heard: ReadonlySet<string>,
  ): boolean
  /** What waits in a chat, oldest first; the same array for as long as it doesn't change. */
  of(threadId: string): ChatWaiting[] | undefined
  /** The chat is gone: what waited in it goes too. Whether anything did. */
  forget(threadId: string): boolean
  /** A reconnect: all but the helpers goes, and is read again. */
  reconnected(): void
  /** No helper of the chat goes on, says a list read after a reconnect: one kept over it, and
      not heard of since, waits no more. Whether any did. */
  helpersRest(threadId: string): boolean
  /** The chats anything is noted for. */
  ids(): string[]
  /** The chats seen with a plan waiting (last run, or before a reconnect) not read again yet. */
  keptPlans(): string[]
}

export function createWaiting(deps: {
  kept?: Kept
  /** The folder a chat works in, for a file's path as the chat shows it. */
  cwdOf?: (threadId: string) => string
}): Waiting {
  const chats = new Map<string, Waits>()
  const cwdOf = deps.cwdOf ?? (() => '')

  const get = (threadId: string) => {
    let waits = chats.get(threadId)
    if (!waits)
      chats.set(threadId, (waits = { asks: new Map(), questions: new Map(), helpers: new Map() }))
    return waits
  }

  function readKept(): string[] {
    try {
      const raw: unknown = JSON.parse(deps.kept?.getItem(PLANS_KEY) ?? '[]')
      return Array.isArray(raw)
        ? raw.filter((id): id is string => typeof id === 'string').slice(0, 200)
        : []
    } catch {
      return []
    }
  }
  /** Kept from the last run and not read yet: they stay kept until they are. */
  const unread = new Set(readKept())

  function keepPlans() {
    if (!deps.kept) return
    const ids = new Set(unread)
    for (const [id, waits] of chats) if (waits.plan) ids.add(id)
    deps.kept.setItem(PLANS_KEY, JSON.stringify([...ids]))
  }

  function askText(threadId: string, request: ApprovalRequest): string {
    // An ask about one tool call says what the call does, as the chat's row of it does.
    const call = request.kind === 'permissions' ? askedTool(request.reason) : undefined
    if (call) {
      const said = describe(call.name, call.args, cwdOf(threadId))
      return oneLine([said.title, said.detail].filter(Boolean).join(' · '), LINE_MAX)
    }
    const text =
      request.kind === 'command'
        ? // Answered from this line alone it is said as it is run; else in words, and the card
          // it is answered on has all of it.
          isWhole(threadId, request)
          ? (request.command ?? '')
          : (commandWords(request.command, cwdOf(threadId)).detail ?? '')
        : request.kind === 'file_change'
          ? shown(request.path ?? '', cwdOf(threadId))
          : request.reason || shown(request.path ?? '', cwdOf(threadId))
    return oneLine(text, LINE_MAX)
  }

  /** Whether an ask's line says all of it, so a yes to the line is a yes to the ask. */
  function isWhole(threadId: string, { kind, command, cwd }: ApprovalRequest): boolean {
    const text = command?.trim() ?? ''
    if (kind !== 'command' || text.length > WHOLE_MAX || !PLAIN.test(text)) return false
    // Run somewhere else than the chat works: the line does not say so.
    return !cwd || cwd === cwdOf(threadId)
  }

  const questionText = (request: UserInputRequest) =>
    oneLine(request.questions.map((one) => one.question).join(' · '), LINE_MAX)

  /** Notes whether a helper waits for you; whether that changed. */
  function foldHelper(threadId: string, item: string, agent: Subagent): boolean {
    const waits = chats.get(threadId)
    waits?.carried?.delete(item)
    const had = waits?.helpers.get(item)
    const asks = agent.state === 'running' && agent.threadId ? agent.attention : undefined
    if (!asks) return waits?.helpers.delete(item) ?? false
    const kind = asks === 'input' ? 'question' : 'approval'
    if (had?.kind === kind) return false
    get(threadId).helpers.set(item, {
      id: `helper:${item}`,
      kind,
      text: oneLine([agent.name, agent.description].filter(Boolean).join(': '), LINE_MAX),
      helper: item,
      since: had?.since ?? Date.now(),
    })
    return true
  }

  /** Lets the helpers go that were kept over a reconnect and not heard of since. */
  function dropCarried(threadId: string): boolean {
    const waits = chats.get(threadId)
    if (!waits?.carried) return false
    const any = waits.carried.size > 0
    for (const item of waits.carried) waits.helpers.delete(item)
    waits.carried = undefined
    if (any) waits.list = undefined
    return any
  }

  /** Folds one event in; whether what waits changed. `ended`: asks and questions that ended
      while a page was read, which the page can't know. */
  function fold(threadId: string, event: DomainEvent, ended?: ReadonlySet<string>): boolean {
    switch (event.type) {
      case 'approval.requested': {
        const { request } = event
        if (ended?.has(request.id)) return false
        const waits = get(threadId)
        if (waits.asks.has(request.id)) return false
        waits.asks.set(request.id, {
          id: request.id,
          kind: 'approval',
          text: askText(threadId, request),
          ...(isWhole(threadId, request) ? { whole: true as const } : {}),
          since: request.createdAt,
        })
        return true
      }
      case 'approval.resolved':
        return chats.get(threadId)?.asks.delete(event.id) ?? false
      case 'user_input.requested': {
        const { request } = event
        if (ended?.has(request.id)) return false
        const waits = get(threadId)
        if (waits.questions.has(request.id)) return false
        waits.questions.set(request.id, {
          id: request.id,
          kind: 'question',
          text: questionText(request),
          since: request.createdAt,
        })
        return true
      }
      case 'user_input.resolved':
        return chats.get(threadId)?.questions.delete(event.id) ?? false
      case 'turn.started': {
        const waits = chats.get(threadId)
        const had = waits?.plan !== undefined
        if (event.turn.plan) get(threadId).planning = { turn: event.turn.id, text: '' }
        else if (waits) waits.planning = undefined
        if (waits) waits.plan = undefined
        return had
      }
      case 'item.started':
        return event.item.subagent
          ? foldHelper(threadId, event.item.id, event.item.subagent)
          : false
      case 'item.completed': {
        if (event.item.subagent) return foldHelper(threadId, event.item.id, event.item.subagent)
        // Only while a plan turn runs: the plan's first line, from the plan or the last words.
        const planning = chats.get(threadId)?.planning
        const { item } = event
        if (!planning || item.turnId !== planning.turn) return false
        const own = item.type === 'plan'
        const said = item.type === 'message' && item.role === 'assistant'
        const words = own || (said && !planning.own) ? item.text?.trim() : undefined
        if (words) {
          planning.text = oneLine(words.replace(/^#+\s*/, ''), LINE_MAX)
          if (own) planning.own = true
        }
        return false
      }
      case 'turn.completed': {
        const waits = chats.get(threadId)
        if (!waits) return false
        // The turn's own asks went with it; app asks (`app-ask-`) and questions outlive the turn.
        let changed = false
        for (const id of [...waits.asks.keys()]) {
          if (isAppAsk(id)) continue
          waits.asks.delete(id)
          changed = true
        }
        const planning = waits.planning
        waits.planning = undefined
        if (planning && planning.turn === event.turnId && event.status === 'completed') {
          waits.plan = {
            id: `plan:${planning.turn}`,
            kind: 'plan',
            text: planning.text,
            since: event.completedAt ?? Date.now(),
          }
          changed = true
        }
        return changed
      }
      case 'thread.error': {
        const waits = chats.get(threadId)
        if (!waits) return false
        let changed = waits.questions.size > 0
        for (const id of [...waits.asks.keys()]) {
          if (isAppAsk(id)) continue
          waits.asks.delete(id)
          changed = true
        }
        waits.questions.clear()
        waits.planning = undefined
        return changed
      }
      default:
        return false
    }
  }

  function changed(threadId: string, plansBefore: boolean) {
    const waits = chats.get(threadId)
    if (waits) waits.list = undefined
    if (plansBefore !== (waits?.plan !== undefined)) keepPlans()
  }

  return {
    heard(threadId, event) {
      const before = chats.get(threadId)?.plan !== undefined
      if (!fold(threadId, event)) return false
      changed(threadId, before)
      return true
    },
    read(threadId, events, ended) {
      const before = chats.get(threadId)?.plan !== undefined
      const wasKept = unread.delete(threadId)
      let any = false
      // A plan kept from the last run stands only if the chat's newest turn still bears it out:
      // the page is folded as it happened, and a later turn ends the plan as it did live.
      for (const event of events) if (fold(threadId, event, ended)) any = true
      if (any) changed(threadId, before)
      else if (wasKept) keepPlans()
      return any
    },
    readHelpers(threadId, helpers, heard) {
      let any = false
      for (const { itemId, subagent } of helpers)
        if (!heard.has(itemId) && foldHelper(threadId, itemId, subagent)) any = true
      if (dropCarried(threadId)) any = true
      const waits = chats.get(threadId)
      if (any && waits) waits.list = undefined
      return any
    },
    of(threadId) {
      const waits = chats.get(threadId)
      if (!waits) return undefined
      if (waits.list) return waits.list
      const list = [...waits.asks.values(), ...waits.questions.values(), ...waits.helpers.values()]
      if (waits.plan) list.push(waits.plan)
      if (list.length === 0) return undefined
      list.sort((a, b) => a.since - b.since)
      waits.list = list
      return list
    },
    forget(threadId) {
      const waits = chats.get(threadId)
      if (!waits) return false
      const had =
        waits.asks.size + waits.questions.size + waits.helpers.size > 0 || waits.plan !== undefined
      chats.delete(threadId)
      if (unread.delete(threadId) || had) keepPlans()
      return had
    },
    reconnected() {
      for (const [id, { plan, helpers }] of chats) {
        // What had a plan is read again, as at the start.
        if (plan) unread.add(id)
        if (helpers.size === 0) chats.delete(id)
        else
          chats.set(id, {
            asks: new Map(),
            questions: new Map(),
            helpers,
            carried: new Set(helpers.keys()),
          })
      }
    },
    helpersRest: dropCarried,
    keptPlans: () => [...unread],
    ids: () => [...chats.keys()],
  }
}
