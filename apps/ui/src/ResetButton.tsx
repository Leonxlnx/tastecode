/**
 * "Use a reset" (the designer's ResetButton): spends one of an account's limit resets, shown
 * only when its readings say it has some and it is full. A reset is a thing of value, so it is
 * never spent by itself and never twice for one wish:
 *
 * - the first click only asks (Cancel / the confirming verb); only the confirming click spends;
 * - the second click of a double click is not a confirmation;
 * - one spend per account a minute, across every window of the app (a Web Lock around a mark
 *   in the window's storage), and none while one is being spent (`resetting`);
 * - the engine sends each spend with its own idempotency key (engine/agents/service.ts).
 *
 * The confirming step and its words are ours (his spends on the first click): for Leon.
 */
import { useState, type MouseEvent } from 'react'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { isOut, spendReset } from './agents'
import { alone } from './chat/resume'
import { RunningIcon } from './icons'

/** The words, for the owner to review. His are `use` and `using`. */
export const RESET_WORDS = {
  use: 'Use a reset',
  using: 'Using a reset…',
  cancel: 'Cancel',
  confirm: 'Yes, use a reset',
} as const

const KEY = 'yolren.agents.resetSpent'
/** No second spend for the same account within this time, from any window. */
export const RESET_QUIET_MS = 60_000

function marks(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {}
  } catch {
    return {}
  }
}

/** Spends one reset of the account unless one was spent for it within `RESET_QUIET_MS`, in
    this window or another. Whether it asked the engine to. */
export async function spendOnce(agent: string, account: string, now = Date.now()) {
  let spent = false
  await alone(`yolren.reset:${agent}@${account}`, () => {
    const all = marks()
    const key = `${agent}@${account}`
    if (now - (all[key] ?? 0) < RESET_QUIET_MS) return
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...all, [key]: now }))
    } catch {
      return
    }
    spendReset(agent, account)
    spent = true
  })
  return spent
}

export function ResetButton({
  agent,
  account,
  className,
  ink,
}: {
  agent: Agent
  account: AgentAccount
  className: string
  ink?: boolean
}) {
  const [asking, setAsking] = useState(false)
  const [sent, setSent] = useState(false)
  if (!account.resets || !isOut(account)) return null
  const busy = account.resetting === true || sent
  if (asking && !busy)
    return (
      <>
        <button type="button" className={className} onClick={() => setAsking(false)}>
          {RESET_WORDS.cancel}
        </button>
        <button
          type="button"
          className={`${className} yl-reset`}
          data-ink=""
          onClick={(event: MouseEvent) => {
            // The second click of a double click on "Use a reset" lands here: not an answer.
            if (event.detail > 1) return
            setAsking(false)
            setSent(true)
            void spendOnce(agent.id, account.id).finally(() =>
              window.setTimeout(() => setSent(false), 2_000),
            )
          }}
        >
          {RESET_WORDS.confirm}
        </button>
      </>
    )
  return (
    <button
      type="button"
      className={`${className} yl-reset`}
      data-ink={ink ? '' : undefined}
      disabled={busy}
      onClick={() => setAsking(true)}
    >
      {busy && <RunningIcon kind="chase" />}
      {busy ? RESET_WORDS.using : RESET_WORDS.use}
    </button>
  )
}
