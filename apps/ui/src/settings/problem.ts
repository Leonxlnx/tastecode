/**
 * What the agents page headlines for an account whose sign-in check failed. The server passes
 * the command's own failure on ("opencode auth list exited with code 1", "auth.status failed"),
 * which says nothing a person can act on; those get one plain sentence and the raw text stays
 * on hover and in the account's opened detail. A problem that is already a sentence (the
 * server's "The browser window was closed") is shown as it is. New.
 */
import type { AgentAccount } from '@yolren/contracts'

export const CHECK_FAILED = 'Couldn’t check sign-in'

// "Codex exited (code 1)": a JSON-RPC agent's process ended (packages/proc/src/jsonrpc.ts).
const RAW =
  /exited with code|\bexited \(code -?\d+\)|\bE[A-Z]{4,}\b|[\w-]+\.[\w-]+ failed|\bspawn\b/

export const isRawProblem = (problem: string) => RAW.test(problem)

export const plainProblem = (problem: string) => (isRawProblem(problem) ? CHECK_FAILED : problem)

const ENDED = /\bexited (?:with code -?\d+|\(code -?\d+\))(?:: (.+))?$/s

/** Why a check failed, in words: the agent's own where it said some. */
export function whyItFailed(name: string, problem: string): string {
  const ended = ENDED.exec(problem)
  if (ended?.[1]) return `${name} says: ${ended[1]}`
  if (ended) return `${name} closed right after it started. Installing it again may help.`
  return isRawProblem(problem) ? `${name} did not answer.` : problem
}

const EXTERNAL_KEY = /\bexternal API key\b|\b(?:ANTHROPIC|OPENAI)_API_KEY\b/i
const SIGN_IN_REFUSED =
  /\bsign[- ]?in\b|\bsigned out\b|\bexpired\b|\bauthenticat|\bunauthorized\b|\b401\b/i

/** Whether a problem describes a bad external API key (fixed in env, not via browser sign-in). */
export const isExternalKeyProblem = (problem: string | undefined): boolean =>
  problem !== undefined && EXTERNAL_KEY.test(problem)

/** Whether a problem indicates an expired or refused sign-in that signing in again can recover. */
export const isSignInProblem = (problem: string | undefined): boolean =>
  problem !== undefined && !EXTERNAL_KEY.test(problem) && SIGN_IN_REFUSED.test(problem)

/** Whether nobody knows if it is signed in, as looking failed: its program may be what is broken. */
export const checkFailed = (account: AgentAccount) =>
  account.signedIn === null &&
  !!account.problem &&
  !isExternalKeyProblem(account.problem) &&
  !isSignInProblem(account.problem)

/** Whether signing in is what it takes to use it. */
export const needsSignIn = (account: AgentAccount) =>
  !isExternalKeyProblem(account.problem) &&
  (!account.signedIn || isSignInProblem(account.problem)) &&
  // Its sign-in is still being looked at: nothing to do yet.
  !(account.signedIn === null && !account.problem)
