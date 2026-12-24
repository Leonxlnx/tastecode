import type { ChatMode, ChatSetup } from '@yolren/contracts'
import { isLegacySource } from '../core/sources'
import type { Source, SourceId } from '../core/types'

/** A cross-agent move waiting for the next message (or under way in `moveIfAsked`). */
export type PendingMove = {
  agent: SourceId
  model: string
  effort: string
  tier?: string | undefined
  mode?: ChatMode | undefined
  /** True when the user explicitly picked a mode while this move was pending. */
  explicitMode?: boolean | undefined
}

/** An account move started by `chat.setup { account }`, tracked so messages behind it abort on failure. */
export type AccountMove = {
  target: string
  failed?: unknown
}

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
  if (!model || !source || source.models.length === 0) return false
  return source.models.some((one) => one.id === model)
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
  if (hadMove && changeMode !== undefined && changeMode === hadMove.mode) {
    return { mode: runnableModeFor(targetSource, confirmedMode), explicitMode: false }
  }
  return {
    mode: changeMode ?? runnableModeFor(targetSource, confirmedMode),
    explicitMode: false,
  }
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
  let current: ChatSetup = { ...base }
  let confirmedMode: ChatMode = base.mode
  let autoDowngradedMode: ChatMode | undefined
  for (const change of changes) {
    const hasAgent =
      typeof change.agent === 'string' && change.agent.length > 0 && !isLegacySource(change.agent)
    if (hasAgent && change.agent !== current.agent) {
      const target = sourceOf(change.agent!)
      let nextMode: ChatMode
      if (autoDowngradedMode !== undefined && change.mode === autoDowngradedMode) {
        nextMode = runnableModeFor(target, confirmedMode)
      } else if (change.mode) {
        nextMode = change.mode
      } else {
        nextMode = runnableModeFor(target, confirmedMode)
      }
      autoDowngradedMode = nextMode !== confirmedMode ? nextMode : undefined
      current = { ...current, ...change, mode: nextMode }
      continue
    }
    if (!hasAgent && change.mode) {
      confirmedMode = change.mode
      autoDowngradedMode = undefined
    }
    current = { ...current, ...change }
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
