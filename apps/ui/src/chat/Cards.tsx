import { useRef, useState } from 'react'
import type { ChatSetup } from '@yolren/contracts'
import {
  accountOf,
  limitName,
  nameOf,
  resets,
  resetsLeft,
  shortNameOf,
  tightest,
  useAgents,
  useNow,
  when,
} from '../agents'
import { AccountMenu } from '../features/accounts/AccountMenu'
import { LimitIcon } from '../icons'
import { ResetButton } from '../ResetButton'
import { ResetInAgent } from '../ResetInAgent'
import { PRODUCT_NAME } from '../product'
import { askSettings } from '../settingsAsk'
import { armResume, CONTINUE, disarmResume, useArmed } from './resume'
import { otherAccounts } from './accountRoom'
import { setChatSetup, took } from './store'

export { CONTINUE }

export function CutCard({
  ms,
  busy,
  onSay,
}: {
  ms: number
  busy: boolean
  onSay: (text: string) => void
}) {
  return (
    <section className="yl-wrap yl-resume" aria-label="Turn cut off">
      <div className="yl-wrap__card yl-resume__card">
        <p className="yl-resume__title">{PRODUCT_NAME} closed before this turn finished</p>
        <p className="yl-resume__line">
          {ms >= 1000 ? `It had worked for ${took(ms)}. ` : ''}The agent can pick up where it
          stopped.
        </p>
      </div>
      <div className="yl-wrap__tray">
        <span className="yl-wrap__ask yl-resume__ask">Its last steps may not have finished.</span>
        <button className="yl-set__btn" data-ink="" disabled={busy} onClick={() => onSay(CONTINUE)}>
          Continue
        </button>
      </div>
    </section>
  )
}

/**
 * A turn stopped at its account's limit (the designer's newer card): what the account says,
 * and the ways forward, each only by the person's click:
 *
 * - "Continue in <account>": this chat, now, on another signed-in account of the same agent that
 *   has room by the readings (accountRoom.ts), the first in line there; with several, "Accounts" is
 *   the menu of them. The chat moves there, says so and carries on.
 * - "Use a reset": one of the account's resets, after a confirmation (ResetButton.tsx).
 * - "Continue at <reset time>": arms the turn to go out by itself once THIS account's window
 *   has reset, on this account and no other (resume.ts). Not offered in a side chat's window.
 */
export function LimitCard({
  chat,
  turn,
  agent: agentId,
  account: chosen,
  setup,
  busy,
  onSay,
}: {
  chat: string
  turn: string
  agent: string | undefined
  account: string | undefined
  setup: ChatSetup | undefined
  busy: boolean
  onSay: (text: string) => void
}) {
  const { agents } = useAgents()
  const armedFor = useArmed(chat)
  const armed = armedFor?.turn === turn ? armedFor : undefined
  const now = useNow(armed ? 5_000 : 30_000)
  const agent = agents.find((one) => one.id === agentId)
  const account = agent ? accountOf(agent, chosen ?? agent.active) : undefined
  const full = account ? tightest(account) : undefined
  const out = account?.standing === 'held' || account?.standing === 'spent'
  // After a restart the limits are not read yet: an armed turn still says when it goes.
  const unread = account?.standing === 'unknown'
  const back = account?.until ?? full?.resetsAt ?? (armed && unread ? armed.at : undefined)
  const waiting = (out || (!!armed && unread)) && !!back && back > now
  const others = agent && account ? otherAccounts(agent, account.id, now) : []
  // The one with room whose turn it is (accountRoom.ts): offered by name, never taken by itself.
  const next = others[0]
  const nextFull = next && tightest(next, now)
  const switcher = useRef<HTMLButtonElement>(null)
  const [choosing, setChoosing] = useState<{ fromKeys: boolean } | null>(null)
  const goOnAs = (id: string) => {
    disarmResume(chat)
    setChatSetup(chat, { account: id })
    onSay(CONTINUE)
  }
  const who = agent && account ? nameOf(agent, account) : (agent?.name ?? 'The agent')
  const spared = !!next || (out && !!account?.resets)
  // Arming lives in the main window, which sends it (chat/resumeWatch.ts).
  const canArm =
    !!chat && !location.hash.startsWith('#side-chat') && !!agent && !!account && !!setup
  return (
    <section className="yl-wrap yl-limitc" aria-label="Limit reached">
      <div className="yl-wrap__card yl-limitc__card">
        <span className="yl-limitc__mark" aria-hidden>
          <LimitIcon size={16} />
        </span>
        <div className="yl-limitc__words">
          <p className="yl-resume__title">
            {who} reached its {limitName(full?.label)}
          </p>
          <p className="yl-resume__line">
            {waiting
              ? armed
                ? `${resets(back, now)}. The turn carries on by itself then.`
                : `${resets(back, now)}.`
              : out
                ? 'Its limit hasn’t reset yet.'
                : 'It’s back now, so the turn can carry on.'}
            {out && account?.resets ? ` ${resetsLeft(account.resets)} left on this account.` : ''}
            {agent && next && nextFull
              ? ` ${shortNameOf(agent, next)} has ${100 - Math.min(100, Math.round(nextFull.percent))}% left.`
              : ''}
          </p>
        </div>
      </div>
      <div className="yl-wrap__tray">
        <button
          ref={switcher}
          className="yl-set__btn"
          aria-haspopup={others.length > 1 ? 'dialog' : undefined}
          aria-expanded={others.length > 1 ? choosing !== null : undefined}
          onClick={(e) => {
            if (others.length < 2) return askSettings('accounts')
            const fromKeys = e.detail === 0
            setChoosing((open) => (open ? null : { fromKeys }))
          }}
        >
          Accounts
        </button>
        {agent && (
          <AccountMenu
            open={choosing !== null && others.length > 1}
            fromKeys={choosing?.fromKeys ?? false}
            anchor={switcher}
            label="Continue in another account"
            agent={agent}
            accounts={others}
            value=""
            onPick={(id) => {
              if (!busy) goOnAs(id)
            }}
            onClose={(returnFocus) => {
              setChoosing(null)
              if (returnFocus) switcher.current?.focus()
            }}
          />
        )}
        <span className="yl-files__gap" />
        {agent && account && (
          <ResetButton
            agent={agent}
            account={account}
            className="yl-set__btn"
            ink={others.length === 0}
          />
        )}
        {agent && account && <ResetInAgent agent={agent} account={account} />}
        {waiting && back && armed ? (
          <button className="yl-set__btn" disabled={busy} onClick={() => disarmResume(chat)}>
            Don’t continue at {when(back, now)}
          </button>
        ) : waiting && back && canArm ? (
          <button
            className="yl-set__btn"
            data-ink={spared ? undefined : ''}
            disabled={busy}
            onClick={() =>
              armResume(chat, {
                turn,
                at: back,
                agent: agent.id,
                account: account.id,
                setup: { ...setup, agent: agent.id },
              })
            }
          >
            Continue at {when(back, now)}
          </button>
        ) : (
          <button
            className="yl-set__btn"
            data-ink={spared ? undefined : ''}
            disabled={busy || waiting}
            onClick={() => onSay(CONTINUE)}
          >
            {waiting ? 'Waiting for the reset' : out ? 'Try again' : 'Continue'}
          </button>
        )}
        {agent && next && (
          <button
            className="yl-set__btn yl-limitc__next"
            data-ink=""
            disabled={busy}
            title={nameOf(agent, next)}
            onClick={() => goOnAs(next.id)}
          >
            Continue in {shortNameOf(agent, next)}
          </button>
        )}
      </div>
    </section>
  )
}
