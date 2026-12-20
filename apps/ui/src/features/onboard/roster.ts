/**
 * The agents the first start offers, in this order (the owner's v1 list, 20 Dec): each by its
 * own command-line tool. Pi and the agents reached through ACP are not offered here.
 */
import type { AgentChoice } from '@yolren/contracts'

export const FIRST_START_AGENTS: readonly string[] = [
  'claude-code',
  'codex',
  'grok',
  'cursor',
  'opencode',
  'antigravity',
]

/** The roster as the first start shows it: only its agents, in its order. */
export function firstStartRoster(roster: readonly AgentChoice[]): AgentChoice[] {
  const at = (choice: AgentChoice) => FIRST_START_AGENTS.indexOf(choice.id)
  return roster
    .filter((choice) => !choice.through && at(choice) >= 0)
    .sort((a, b) => at(a) - at(b))
}
