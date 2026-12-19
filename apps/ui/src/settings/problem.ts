/**
 * What the agents page headlines for an account whose sign-in check failed. The server passes
 * the command's own failure on ("opencode auth list exited with code 1", "auth.status failed"),
 * which says nothing a person can act on; those get one plain sentence and the raw text stays
 * on hover and in the account's opened detail. A problem that is already a sentence (the
 * server's "The browser window was closed") is shown as it is. New.
 */
export const CHECK_FAILED = 'Couldn’t check sign-in'

// "Codex exited (code 1)": a JSON-RPC agent's process ended (packages/proc/src/jsonrpc.ts).
const RAW =
  /exited with code|\bexited \(code -?\d+\)|\bE[A-Z]{4,}\b|[\w-]+\.[\w-]+ failed|\bspawn\b/

export const isRawProblem = (problem: string) => RAW.test(problem)

export const plainProblem = (problem: string) => (isRawProblem(problem) ? CHECK_FAILED : problem)
