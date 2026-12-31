import type { Agent } from '@yolren/contracts'

/**
 * Where a person goes who has no agent to work with yet: to the accounts, where every agent on this
 * computer has its Sign in, and to the agents while there is none to sign in to.
 */
export const signInPage = (agents: readonly Agent[]): 'accounts' | 'agents' =>
  agents.some((agent) => agent.installed !== false && agent.login) ? 'accounts' : 'agents'
