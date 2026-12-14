/**
 * A chat whose agent's program is there but exits before it has started says so in words a
 * person can act on, instead of the raw process line ("Claude Code process exited with code 1").
 *
 * An adapter marks such an error with `startExitCode` (the exit code of a process that ended
 * before it answered its start and gave no reason of its own); every other error, a reason the
 * agent gave included, goes on unchanged. The name is the chat's agent as the app shows it.
 */

/** The property an adapter sets on a start that ended with its process gone and no reason. */
export const START_EXIT_CODE = 'startExitCode'

/** The exit code an adapter marked on `error` or one of its causes, if any. */
export function startExitCode(error: unknown): number | undefined {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined
    const code = (current as Record<string, unknown>)[START_EXIT_CODE]
    if (typeof code === 'number' && Number.isFinite(code)) return code
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

/** `error` in the words a failed send shows when the agent never started; else `error` itself. */
export function agentStartFailure<Cause>(error: Cause, agentName: string): Cause | Error {
  const code = startExitCode(error)
  if (code === undefined) return error
  return new Error(
    `${agentName} couldn't start (it exited with code ${code}). Check it in Settings › Agents.`,
    { cause: error },
  )
}
