/**
 * "Reset in <agent>": opens the account's own agent at its limit-reset dialog in a terminal
 * (`agents.openReset`, the server's `usage.openLimitReset`); the app spends nothing and types
 * nothing. Shown only while the account says a reset can be started there (`resetInAgent`: its
 * agent declares such a dialog and a window of the account is full) and no such dialog is open
 * for it yet; it acts only on the person's own click.
 *
 * It asks first, the way "Use a reset" does (ResetButton.tsx): Claude Code's own text says that
 * at a full 5-hour limit its bare `/limit-reset` resets at once and uses the weekly limit, with
 * no question of its own. So the first click only asks; only the confirming click opens it, and
 * the second click of a double click is not a confirmation.
 */
import { useState, type MouseEvent } from 'react'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { openReset } from './agents'
import { RESET_WORDS } from './ResetButton'

export const resetInAgentLabel = (agent: Pick<Agent, 'name'>) => `Reset in ${agent.name}`

/** The words, for the owner to review: each one is said only here. */
export const RESET_IN_AGENT_WORDS = {
  ask: (agent: Pick<Agent, 'name'>) =>
    `${agent.name} may reset your 5-hour limit right away, which uses your weekly limit.`,
  cancel: RESET_WORDS.cancel,
  confirm: 'Yes, reset now',
  /** The way out of the open dialog, on the account's row (the sign-in's own word). */
  close: 'Cancel',
  /** The line over the open dialog's terminal. */
  terminal: (agentPossessive: string, product: string) =>
    `${agentPossessive} own limit reset. ${product} types nothing into it. Cancel it when you are done.`,
} as const

export function ResetInAgent({
  agent,
  account,
  className = 'yl-set__btn',
  ink,
  onAsk,
}: {
  agent: Agent
  account: AgentAccount
  className?: string
  ink?: boolean
  /** Shows the question somewhere of the caller's (Settings: under the row); without it, inline. */
  onAsk?: (question: string | null) => void
}) {
  const [asking, setAskingState] = useState(false)
  const setAsking = (next: boolean) => {
    setAskingState(next)
    onAsk?.(next ? RESET_IN_AGENT_WORDS.ask(agent) : null)
  }
  if (!account.resetInAgent || account.resetTerminal) return null
  if (asking)
    return (
      <>
        {!onAsk && <span className="yl-set__note">{RESET_IN_AGENT_WORDS.ask(agent)}</span>}
        <button type="button" className={className} onClick={() => setAsking(false)}>
          {RESET_IN_AGENT_WORDS.cancel}
        </button>
        <button
          type="button"
          className={className}
          data-ink=""
          onClick={(event: MouseEvent) => {
            // The second click of a double click on "Reset in …" lands here: not an answer.
            if (event.detail > 1) return
            setAsking(false)
            openReset(agent.id, account.id)
          }}
        >
          {RESET_IN_AGENT_WORDS.confirm}
        </button>
      </>
    )
  return (
    <button
      type="button"
      className={className}
      data-ink={ink ? '' : undefined}
      onClick={() => setAsking(true)}
    >
      {resetInAgentLabel(agent)}
    </button>
  )
}
