import type { Agent, AgentAccount } from '@yolren/contracts'
import { logoFor, planName, resets, shortNameOf, tightest } from './agents'
import { atLimit } from './chat/accountRoom'
import type { Choice } from './ChoiceMenu'
import { showLimit, type LimitDisplay } from './features/usage/limitDisplay'
import { ProviderLogo } from './ProviderLogo'

/** The rows of a menu that picks one of an agent's accounts: what each is called, its plan, and
    how much of its fullest shared limit is used. One at its limit says when it is back. */
export function accountChoices(
  agent: Agent,
  accounts: readonly AgentAccount[],
  display: LimitDisplay,
  now = Date.now(),
): Choice[] {
  return accounts.map((account) => {
    const limit = tightest(account, now)
    const back = atLimit(account) ? resets(account.until ?? limit?.resetsAt, now) : ''
    return {
      id: account.id,
      icon: <ProviderLogo src={logoFor(agent)} />,
      label: shortNameOf(agent, account),
      detail:
        [!back && planName(account.plan), limit && showLimit(limit, display).text, back]
          .filter(Boolean)
          .join(' · ') || 'Signed in',
    }
  })
}
