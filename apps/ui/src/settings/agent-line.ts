/**
 * What an agent's row in Settings › Agents says: who it runs as under its name, and at its end how that
 * stands. Each thing is said once and only where it is true: with nobody's name known, how it stands
 * takes the line under the name ("Signed in") and the row's end stays empty.
 */
import type { Agent } from '@yolren/contracts'
import { accountOf, nameOf, planName } from '../agents'
import type { LimitDisplay } from '../features/usage/limitDisplay'
import { standingText } from './Accounts'
import { CHECK_FAILED, checkFailed, needsSignIn } from './problem'

export type AgentLine = {
  /** Under its name; empty where there is nothing to add. */
  about: string
  /** At its end, before the arrow. */
  state?: { text: string; high?: boolean }
  /** Its Sign in stands at its end instead. */
  signsIn: boolean
}

export function agentLine(agent: Agent, now: number, display: LimitDisplay): AgentLine {
  if (agent.installed === false) return { about: '', signsIn: false }
  const account = accountOf(agent, agent.active)
  const name = account ? nameOf(agent, account) : ''
  const plan = account?.plan ? planName(account.plan) : ''
  const who =
    agent.accounts.length > 1
      ? `${agent.accounts.length} accounts · ${name}`
      : [name !== agent.name && name, plan !== name && plan].filter(Boolean).join(' · ')
  if (!account)
    return { about: who || (agent.installed ? 'No account yet' : 'Looking for it'), signsIn: false }
  if (agent.login && needsSignIn(account) && !account.signingIn)
    return {
      about: who || (checkFailed(account) ? CHECK_FAILED : 'No account yet'),
      signsIn: true,
    }
  const { text, high, of } = standingText(account, now, display)
  const state = { text, ...(high ? { high } : {}) }
  // Nobody can ask one that has no sign-in of its own (a key, a tool you added) whether it is signed in.
  if (!agent.login && account.signedIn === null && !account.problem && !of)
    return { about: who || (agent.installed ? 'Ready' : 'Looking for it'), signsIn: false }
  if (who) return { about: who, state, signsIn: false }
  if (account.problem) return { about: '', state, signsIn: false }
  // Its limits, or that they are reached: said at its end, as every agent's are.
  if (of || high) return { about: 'Signed in', state, signsIn: false }
  return { about: agent.installed === null ? 'Looking for it' : text, signsIn: false }
}
