/**
 * "Reset in <agent>": opens the account's own agent at its limit-reset dialog in a terminal
 * (`agents.openReset`, the server's `usage.openLimitReset`), where the person reads and confirms;
 * the app spends nothing and types nothing. Shown only while the account says a reset can be
 * started there (`resetInAgent`: its agent declares such a dialog and a window of the account is
 * full) and no such dialog is open for it yet; it acts only on the person's own click.
 */
import type { Agent, AgentAccount } from '@yolren/contracts'
import { openReset } from './agents'

export const resetInAgentLabel = (agent: Pick<Agent, 'name'>) => `Reset in ${agent.name}`

export function ResetInAgent({
  agent,
  account,
  className = 'yl-set__btn',
  ink,
}: {
  agent: Agent
  account: AgentAccount
  className?: string
  ink?: boolean
}) {
  if (!account.resetInAgent || account.resetTerminal) return null
  return (
    <button
      type="button"
      className={className}
      data-ink={ink ? '' : undefined}
      onClick={() => openReset(agent.id, account.id)}
    >
      {resetInAgentLabel(agent)}
    </button>
  )
}
