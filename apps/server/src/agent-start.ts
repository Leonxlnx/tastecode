/**
 * A chat whose agent's program is there but exits before it has started says so in words a
 * person can act on, instead of the raw process line ("Claude Code process exited with code 1").
 *
 * An adapter marks such an error with `startExitCode` (the exit code of a process that ended
 * before it answered its start without one of the refusals it words itself) and, when the
 * process wrote something, `startExitDetail` (its last line, redacted as the adapter redacts).
 * A program that is not there at all (`spawn … ENOENT`) says that. Every other error, a refusal
 * the agent words itself included, goes on unchanged. The name is the chat's agent as the app
 * shows it.
 */

/** The property an adapter sets on a start that ended with its process gone. */
export const START_EXIT_CODE = 'startExitCode'
/** The last line that process wrote, when it wrote one. */
export const START_EXIT_DETAIL = 'startExitDetail'

/** How much of the agent's own line the sentence carries. */
const DETAIL_CHARS = 200

type StartExit = { code: number; detail?: string }

/** The exit an adapter marked on `error` or one of its causes, if any. */
export function startExit(error: unknown): StartExit | undefined {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined
    const marked = current as Record<string, unknown>
    const code = marked[START_EXIT_CODE]
    if (typeof code === 'number' && Number.isFinite(code)) {
      const detail = oneLine(marked[START_EXIT_DETAIL])
      return detail ? { code, detail } : { code }
    }
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

/** The exit code an adapter marked on `error` or one of its causes, if any. */
export function startExitCode(error: unknown): number | undefined {
  return startExit(error)?.code
}

/** Whether the agent's program could not be found when it was to be started. */
function isMissingProgram(error: unknown): boolean {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (!(current instanceof Error)) return false
    const { code, syscall, cause } = current as NodeJS.ErrnoException & { cause?: unknown }
    if (code === 'ENOENT' && syscall?.startsWith('spawn')) return true
    // An SDK that words the failure itself keeps only the text of it.
    if (/\bspawn\b.+\bENOENT\b/.test(current.message)) return true
    current = cause
  }
  return false
}

/** One line of the agent's words: no control characters, cut at about 200 characters. */
function oneLine(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const lines = value
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/\p{Cc}/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
  const line = lines.at(-1)
  if (!line) return undefined
  return line.length > DETAIL_CHARS ? `${line.slice(0, DETAIL_CHARS - 1).trimEnd()}…` : line
}

/** `error` in the words a failed send shows when the agent never started; else `error` itself. */
export function agentStartFailure<Cause>(error: Cause, agentName: string): Cause | Error {
  const exit = startExit(error)
  if (!exit && isMissingProgram(error))
    return new Error(
      `${agentName} isn't installed on this computer, or can't be found. Check it in Settings › Agents.`,
      { cause: error },
    )
  if (!exit) return error
  const head = `${agentName} couldn't start (it exited with code ${exit.code})`
  const said = exit.detail
    ? `${head}: ${exit.detail}${/[.!?…]$/.test(exit.detail) ? '' : '.'}`
    : `${head}.`
  return new Error(`${said} Check it in Settings › Agents.`, { cause: error })
}
