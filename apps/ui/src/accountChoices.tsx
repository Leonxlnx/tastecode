import type { Agent, AgentAccount, AgentId, AgentLimit } from '@yolren/contracts'
import { calledByPlan, logoFor, nameOf, planName, shortNameOf, tightest } from './agents'
import { atLimit } from './chat/accountRoom'
import type { Choice } from './ChoiceMenu'
import type { LimitDisplay } from './features/usage/limitDisplay'
import { LimitMeter } from './features/usage/LimitMeter'
import { ProviderLogo } from './ProviderLogo'

/** The limit an account is told by where there is room for one: its fullest, else the one it waits for. */
function told(account: AgentAccount, now: number): AgentLimit | undefined {
  const limit = tightest(account, now)
  return limit ?? (atLimit(account) ? account.limits[0] : undefined)
}

/** An account among those of every agent: two agents each have one called `default`. */
export const accountKey = (agent: AgentId, account: string) => `${agent} ${account}`

/**
 * The rows of a menu that picks one of an agent's accounts: what each is called, its plan, whether new
 * chats use it, and how much of its fullest shared limit is used, with when it starts over.
 */
export function accountChoices(
  agent: Agent,
  accounts: readonly AgentAccount[],
  display: LimitDisplay,
  now = Date.now(),
  /** Among those of other agents: which of them it is stands over the first. */
  among = false,
): Choice[] {
  return accounts.map((account) => {
    const limit = told(account, now)
    const name = shortNameOf(agent, account)
    const plan = planName(account.plan)
    const about = [
      !calledByPlan(account) && plan !== name && plan,
      agent.accounts.length > 1 && agent.active === account.id && 'New chats',
    ].filter(Boolean)
    const whole = nameOf(agent, account)
    return {
      id: accountKey(agent.id, account.id),
      ...(among ? { group: agent.name } : {}),
      icon: <ProviderLogo src={logoFor(agent)} />,
      label: name,
      detail: about.join(' · ') || (whole !== name ? whole : (account.email ?? 'Signed in')),
      ...(limit
        ? {
            end: (
              <LimitMeter name={name} account={account} limit={limit} display={display} now={now} />
            ),
          }
        : account.metered
          ? { end: 'Billed by use' }
          : {}),
    }
  })
}
