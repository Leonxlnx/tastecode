import type { ChatMode, ChatSetup } from '@yolren/contracts'
import { isLegacySource } from '../core/sources'
import type { Source, SourceId } from '../core/types'

/** A cross-agent move waiting for the next message (or under way in `moveIfAsked`). */
export type PendingMove = {
  agent: SourceId
  model: string
  effort: string
  tier?: string | undefined
  /** The account to be on there; without one, the one that is active there. */
  account?: string | undefined
  mode?: ChatMode | undefined
  /** True when the user explicitly picked a mode while this move was pending. */
  explicitMode?: boolean | undefined
}

/** An account move started by `chat.setup { account }`, tracked so messages behind it abort on failure. */
export type AccountMove = {
  target: string
  /** Stops the turn under way instead of waiting for its end. */
  now?: true
  failed?: unknown
  /** The later pick that took its place before it was made: refused, it is refused too. */
  by?: AccountMove
}

/** Why an account move, or the one that took its place, was refused. */
export const refusalOf = (move: AccountMove | undefined): unknown =>
  move?.failed ?? (move?.by && refusalOf(move.by))

/** A permission change on its way to the server. */
export type ModeChange = {
  mode: ChatMode
  failed?: unknown
}

/** With Auto-review a reviewer lets pass what Auto would put to the person. */
const FREEDOM: Record<ChatMode, number> = { ask: 0, auto: 1, review: 2, full: 3 }

/** Whether a change the server refused holds back what was written after it: the message would
    run with more access than was picked. `has`: what the server has, unless that is not known. */
export const holdsBack = (change: ModeChange, has: ChatMode | undefined): boolean =>
  change.failed !== undefined && FREEDOM[change.mode] < FREEDOM[has ?? 'full']

/** What a message that moves the chat keeps of a change the server refused: never more access than
    was picked for it, as the move itself still says what it runs with. */
export const afterRefusal = (picked: ChatMode, before: ChatMode | undefined) =>
  before !== undefined && FREEDOM[before] < FREEDOM[picked] ? before : picked

/** Whether a source's declared capabilities allow a permission mode. Unknown capabilities stay permissive. */
export function sourceSupportsMode(source: Source | undefined, mode: ChatMode): boolean {
  const can = source?.capabilities
  if (!can) return true
  if (mode === 'ask') return can.approvals === true && can.askFirst !== false
  if (mode === 'review') return can.autoReview === true
  return true
}

/** The closest runnable mode on `source` for `mode`, falling back to `auto` when unsupported. */
export function runnableModeFor(source: Source | undefined, mode: ChatMode): ChatMode {
  return sourceSupportsMode(source, mode) ? mode : 'auto'
}

/** Whether `source` declares `model` in its model list (false when unknown or absent). */
export function sourceHasModel(source: Source | undefined, model: string | undefined): boolean {
  return Boolean(model && source?.models.some((one) => one.id === model))
}

/**
 * Resolves the mode for a cross-agent pick so an automatic downgrade for an agent without
 * Ask first (Cursor, Pi) never overwrites an explicit choice or leaks onto another agent that
 * supports the chat's confirmed mode.
 */
export function resolvePendingMoveMode(options: {
  changeMode: ChatMode | undefined
  confirmedMode: ChatMode
  hadMove: PendingMove | undefined
  targetSource: Source | undefined
}): { mode: ChatMode | undefined; explicitMode: boolean } {
  const { changeMode, confirmedMode, hadMove, targetSource } = options
  if (hadMove?.explicitMode) {
    const mode =
      changeMode ?? (hadMove.mode ? runnableModeFor(targetSource, hadMove.mode) : undefined)
    return { mode, explicitMode: true }
  }
  const picked = changeMode === hadMove?.mode ? undefined : changeMode
  return { mode: picked ?? runnableModeFor(targetSource, confirmedMode), explicitMode: false }
}

/**
 * Folds pending `chat.setup` patches accumulated before `thread.start` onto an initial setup,
 * keeping automatic cross-agent mode downgrades reversible until explicitly changed.
 */
export function foldSetupChanges(
  base: ChatSetup,
  changes: readonly Partial<ChatSetup>[],
  sourceOf: (id: SourceId) => Source | undefined,
): ChatSetup {
  let current = { ...base }
  let confirmedMode = base.mode
  let autoDowngradedMode: ChatMode | undefined
  for (const change of changes) {
    const { agent, mode } = change
    const hasAgent = typeof agent === 'string' && agent.length > 0 && !isLegacySource(agent)
    const previousAgent = current.agent
    current = { ...current, ...change }
    if (hasAgent && agent !== previousAgent) {
      // An account is one agent's: that of the agent before is none of this one's.
      if (!change.account) delete current.account
      const target = sourceOf(agent)
      current.mode =
        mode && mode !== autoDowngradedMode ? mode : runnableModeFor(target, confirmedMode)
      autoDowngradedMode = current.mode !== confirmedMode ? current.mode : undefined
    } else if (!hasAgent && mode) {
      confirmedMode = mode
      autoDowngradedMode = undefined
    }
  }
  return current
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : ''

/** Server refused `thread.changeProvider` because a turn is still running or starting. */
export const isTurnBusyMoveError = (error: unknown): boolean =>
  /wait for the current turn to finish/i.test(errorMessage(error))

/** Server refused `thread.changeProvider` because prompts are still queued. */
export const isQueuedMoveError = (error: unknown): boolean =>
  /queued prompts before the chat moves/i.test(errorMessage(error))
