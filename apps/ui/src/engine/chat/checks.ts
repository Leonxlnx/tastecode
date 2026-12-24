/**
 * Another agent's check of what a turn changed (`chat.check`, `chat.stopCheck`), on the
 * server's `thread.checkTurn`: the agent picked reads the turn's changes and is told no to
 * all it asks for. The check itself comes as an item of the chat's log that names the checked
 * turn; the mirror puts it on that turn's end (mirror.ts), wherever the chat is by then.
 */
import type { ChatCheck, TurnCheckClientMessage } from '@yolren/contracts'
import type { Item, Subagent } from '../core/dev'
import { parseSourceId, sourceId } from '../core/sources'
import type { Connection, Emit } from '../core/types'
import { helperOf } from './helpers'
import { shown } from './items'

/** A check from the item that shows it, in a chat that works in `cwd`. */
export function checkOf(
  item: Pick<Item, 'id' | 'createdAt'>,
  agent: Subagent,
  cwd: string,
): ChatCheck {
  const { state, at, ms } = helperOf(item, agent)
  const report = agent.summary?.trim()
  const changed = agent.changedFiles?.map((file) => shown(file, cwd))
  return {
    id: item.id,
    agent: agent.provider ? sourceId({ provider: agent.provider, agent: agent.agent }) : '',
    ...(agent.model ? { model: agent.model } : {}),
    state,
    ...(agent.queued ? { queued: true as const } : {}),
    at,
    ...(ms !== undefined ? { ms } : {}),
    ...(report ? { report } : {}),
    ...(changed?.length ? { changed } : {}),
  }
}

/** A turn's checks with one of them as it now stands. */
export function withCheck(checks: ChatCheck[] | undefined, check: ChatCheck): ChatCheck[] {
  if (!checks?.some((one) => one.id === check.id)) return [...(checks ?? []), check]
  return checks.map((one) => (one.id === check.id ? check : one))
}

/** Which agent can't be asked from here, though the window offers only those that can. */
const NOT_THIS_AGENT = 'This agent can’t check changes.'

export function createChecks(deps: {
  request: Connection['request']
  emit: Emit
  threadOf: (ui: string) => string | undefined
  why: (error: unknown) => string
}) {
  const { request, emit, threadOf, why } = deps

  async function start(message: Extract<TurnCheckClientMessage, { type: 'chat.check' }>) {
    const id = String(message.id)
    try {
      const threadId = threadOf(message.chat)
      const ref = parseSourceId(message.agent)
      if (!threadId) throw new Error(why(undefined))
      if (!ref || ref.connectionId) throw new Error(NOT_THIS_AGENT)
      await request('thread.checkTurn', {
        threadId,
        turnId: message.turn.replace(/^turn:/, ''),
        provider: ref.provider,
        ...(ref.agent ? { agent: ref.agent } : {}),
        ...(message.model ? { model: message.model } : {}),
        ...(message.effort ? { effort: message.effort } : {}),
      })
      emit({ type: 'chat.checkStarted', id, ok: true })
    } catch (error) {
      emit({ type: 'chat.checkStarted', id, ok: false, error: why(error) })
    }
  }

  return {
    handle(message: TurnCheckClientMessage): void {
      if (message.type === 'chat.check') return void start(message)
      const threadId = threadOf(message.chat)
      if (!threadId) return
      // Ended meanwhile, or the server is away: what the check says of itself stands.
      request('thread.stopCheck', { threadId, itemId: message.check }).catch(() => undefined)
    },
  }
}
