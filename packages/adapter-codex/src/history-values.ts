import type { ProviderHistorySession } from '@harness/contracts'

/**
 * `startedByProgram`: a program ran the session, and no person asked for it. The server reads
 * the same field; `packages/contracts` does not have it.
 */
export type SavedSession = ProviderHistorySession & { startedByProgram?: true }

/** What a session's source says of it: a sub-agent's, a program's, or (neither) a person's. */
export type SessionOrigin = Pick<SavedSession, 'internal' | 'startedByProgram'>

/**
 * The source as a rollout or the state index has it. `codex exec` writes "exec", also when it
 * reviews; TasteCode's own sessions and those of Codex's other apps have another one, and a
 * missing one is Codex's default for old sessions of a person.
 */
export function sessionOrigin(source: unknown): SessionOrigin {
  if (source === 'exec') return { startedByProgram: true }
  return 'subagent' in object(source) ? { internal: true } : {}
}

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function timestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value))
    return value < 1e12 ? value * 1000 : value
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : fallback
}
