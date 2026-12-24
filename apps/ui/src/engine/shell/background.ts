/**
 * Which work a chat goes on with after its turn counts as work: what an update, a quit, the
 * computer's sleep and the sidebar's working mark wait for. Helpers always do. A background
 * command does only while it is young: nothing says which command is a local server that runs
 * until someone stops it, and one of those must not hold an update back for ever.
 */
import type { ChatBackground } from '@yolren/contracts'
import type { ServerSession } from '../core/types'

type Work = NonNullable<ServerSession['background']>

/** How long a command holds an update back and keeps its chat's working mark. */
export const COMMAND_HOLDS_MS = 30 * 60_000
/** How long a command keeps the computer awake: a long test run or build may take that long. */
export const COMMAND_AWAKE_MS = 2 * 60 * 60_000

/** When a chat's newest command stops counting; undefined when it has none or it is past that. */
export function commandHoldsUntil(
  work: Pick<Work, 'commands' | 'newestCommandAt'>,
  now: number,
  limit = COMMAND_HOLDS_MS,
): number | undefined {
  if (work.commands === 0 || work.newestCommandAt === undefined) return undefined
  const until = work.newestCommandAt + limit
  return until > now ? until : undefined
}

export const holds = (
  work: Pick<Work, 'agents' | 'commands' | 'newestCommandAt'> | undefined,
  now: number,
  limit = COMMAND_HOLDS_MS,
): boolean =>
  work !== undefined && (work.agents > 0 || commandHoldsUntil(work, now, limit) !== undefined)

/** The field for a chat's summary; none when nothing goes on. */
export function backgroundField(
  work: Work | undefined,
  now: number,
): { background?: ChatBackground } {
  return work && work.agents + work.commands > 0
    ? { background: { ...work, busy: holds(work, now) } }
    : {}
}
