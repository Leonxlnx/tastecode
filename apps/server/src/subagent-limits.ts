/**
 * How far sub-agents may go. One place, so a change to a limit is one diff.
 *
 * How many work at once has no fixed number: a start beyond `subagentSlots`
 * waits its turn and is never refused, and a provider that says it is asked too
 * much gets fewer at once (subagent-pace.ts). The numbers here only stop an
 * agent that goes round in circles.
 */
export const SUBAGENT_LIMITS = {
  /** Unfinished sub-agents of one chat, the waiting ones included. */
  openPerChat: 64,
  /** A chat's own sub-agents are level 1; those of the last level start none. */
  levels: 3,
  /** Turns in a row that results may start in a chat without a word from the user. */
  wakesInARow: 20,
  /** How often one run goes on by itself after the app closed under it. */
  restarts: 2,
  /** How often one run is tried again after its provider was asked too much. */
  rateLimitRetries: 4,
  /** Characters a task may have. */
  taskCharacters: 32_000,
  /**
   * The longest single wait. Engines end an MCP call that runs too long
   * (Codex after 60 s by default), so a longer wait is the caller's loop.
   */
  waitSeconds: 50,
  /** Characters of a sub-agent's final message handed back; the start and end are kept. */
  resultCharacters: 20_000,
} as const

/** A run the app closed under this long ago is left ended: nobody waits for it any more. */
export const SUBAGENT_RESTART_LIMIT_MS = 12 * 60 * 60 * 1000

/**
 * How many sub-agents work at once in the whole app: each is a process of its
 * own, so the computer's memory decides, one per gigabyte.
 */
export function subagentSlots(totalMemory: number): number {
  return Math.min(32, Math.max(4, Math.round(totalMemory / 1024 ** 3)))
}
