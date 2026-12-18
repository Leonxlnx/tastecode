/**
 * How a failed load of an agent's page crosses from main to the window. Main answers it instead
 * of throwing (a throw in an IPC handler is logged as a main-process error, and a page that does
 * not load is the page's failure, not the app's); preload turns the answer back into the
 * rejection the window's agent command reports, with the load's own message.
 */
export const AGENT_LOAD_FAILED = 'agentLoadFailed'

export const agentLoadFailed = (message: string) => ({ [AGENT_LOAD_FAILED]: message })

/** Main's answer as the window gets it: a failed load rejects with its message. */
export function agentActAnswer(answer: unknown): unknown {
  const failed =
    typeof answer === 'object' && answer !== null
      ? (answer as Record<string, unknown>)[AGENT_LOAD_FAILED]
      : undefined
  if (typeof failed === 'string') throw new Error(failed)
  return answer
}
