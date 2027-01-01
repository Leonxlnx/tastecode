import { useRef, useState } from 'react'
import type { Agent, ChatSetup } from '@yolren/contracts'
import {
  accountOf,
  limitName,
  logoFor,
  nameOf,
  resetsLeft,
  shortNameOf,
  tightest,
  useAgents,
  useNow,
  when,
} from '../agents'
import { AccountMenu } from '../features/accounts/AccountMenu'
import { roomThere, setupThere, useElsewhere } from '../features/accounts/elsewhere'
import { LogoDots } from '../features/limit/LogoDots'
import { windowLength } from '../engine/agents/limit-words'
import { ResetButton } from '../ResetButton'
import { ResetInAgent } from '../ResetInAgent'
import { PRODUCT_NAME } from '../product'
import { askSettings } from '../settingsAsk'
import { armResume, CONTINUE, disarmResume, useArmed } from './resume'
import { otherAccounts } from './accountRoom'
import { setChatSetup, took } from './store'

export { CONTINUE }

/** Sends to the chat the card stands in. `setup`: what the chat has just been changed to. */
export type Say = (text: string, how?: { passedOn?: true; setup?: ChatSetup }) => void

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

/** What is left until then, the letters small: "3h 24m", "2d 5h", "12m". */
function Left({ ms }: { ms: number }) {
  const mins = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(mins / 60)
  const parts: [number, string][] =
    hours >= 24
      ? [
          [Math.floor(hours / 24), 'd'],
          [hours % 24, 'h'],
        ]
      : [
          [hours, 'h'],
          [mins % 60, 'm'],
        ]
  return (
    <p className="yl-limitc__left" aria-hidden>
      {parts
        .filter(([count]) => count > 0)
        .map(([count, unit]) => (
          <span key={unit}>
            {count}
            <small>{unit}</small>
          </span>
        ))}
    </p>
  )
}

/** "at 10:45 AM", "Monday 10:45 AM". */
function backAt(at: number, now: number) {
  const words = when(at, now)
  return /^\d+:/.test(words) ? `at ${words}` : words
}

/**
 * A turn stopped at its account's limit: how long until it is back, large, and the agent's logo of
 * dots that fills up until then (LogoDots.tsx); what the account says,
 * and the ways forward, each only by the person's click:
 *
 * - "Continue in <account>": this chat, now, on another signed-in account of the same agent that
 *   has room by the readings (accountRoom.ts), the first in line there; with several, "Accounts" is
 *   the menu of them. The chat moves there, says so and carries on. The accounts of the other
 *   agents stand in that menu too, and the first of those with room is offered by its agent's name
 *   where no account of this one has any.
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
  onSay: Say
}) {
  const { agents } = useAgents()
  const elsewhere = useElsewhere(setup && agentId, true)
  const armedFor = useArmed(chat)
  const armed = armedFor?.turn === turn ? armedFor : undefined
  const now = useNow(armed ? 5_000 : 30_000)
  const agent = agents.find((one) => one.id === agentId)
  const account = agent ? accountOf(agent, chosen ?? agent.active) : undefined
  const full = account ? tightest(account, now) : undefined
  const out = account?.standing === 'held' || account?.standing === 'spent'
  // After a restart the limits are not read yet: an armed turn still says when it goes.
  const unread = account?.standing === 'unknown'
  const back = account?.until ?? full?.resetsAt ?? (armed && unread ? armed.at : undefined)
  const waiting = (out || (!!armed && unread)) && !!back && back > now
  const others = agent && account ? otherAccounts(agent, account.id, now) : []
  // The one with room whose turn it is (accountRoom.ts): offered by name, never taken by itself.
  const next = others[0]
  const there = next ? undefined : roomThere(elsewhere)
  const length = full && windowLength(full.label)
  // How much of the window has gone by: the logo is whole again when the account is.
  const done = waiting ? (length ? 1 - (back - now) / length : 0) : out ? 0 : 1
  const nextFull = next ? tightest(next, now) : there && tightest(there.account, now)
  const switcher = useRef<HTMLButtonElement>(null)
  const [choosing, setChoosing] = useState<{ fromKeys: boolean } | null>(null)
  const goOnAs = (id: string) => {
    disarmResume(chat)
    setChatSetup(chat, { account: id })
    onSay(CONTINUE)
  }
  const goOnThere = (other: Agent, id: string) => {
    const moved = setup && setupThere(chat, setup, other, id)
    if (!moved) return
    disarmResume(chat)
    setChatSetup(chat, moved)
    onSay(CONTINUE, { setup: { ...setup, ...moved } })
  }
  /** The name of who goes on: an account of this agent, else the other agent. */
  const nextName = agent && next ? shortNameOf(agent, next) : there?.agent.name
  const menu = others.length > 1 || elsewhere.length > 0
  const who = agent && account ? nameOf(agent, account) : (agent?.name ?? 'The agent')
  const spared = !!nextName || (out && !!account?.resets)
  // Arming lives in the main window, which sends it (chat/resumeWatch.ts).
  const canArm =
    !!chat && !location.hash.startsWith('#side-chat') && !!agent && !!account && !!setup
  return (
    <section className="yl-wrap yl-limitc" aria-label="Limit reached">
      <div className="yl-wrap__card yl-limitc__card">
        <div className="yl-limitc__words">
          {waiting && <Left ms={back - now} />}
          <p className="yl-resume__title">
            {who} reached its {limitName(full?.label)}
          </p>
          <p className="yl-resume__line">
            {waiting
              ? armed
                ? `The turn carries on by itself ${backAt(back, now)}.`
                : `Back ${backAt(back, now)}.`
              : out
                ? 'Its limit hasn’t reset yet.'
                : 'It’s back now, so the turn can carry on.'}
            {out && account?.resets ? ` ${resetsLeft(account.resets)} left on this account.` : ''}
            {nextName && nextFull
              ? ` ${nextName} has ${100 - Math.min(100, Math.round(nextFull.percent))}% left.`
              : ''}
          </p>
        </div>
        {agent && <LogoDots src={logoFor(agent)} done={done} />}
      </div>
      <div className="yl-wrap__tray">
        <button
          ref={switcher}
          className="yl-set__btn"
          aria-haspopup={menu ? 'dialog' : undefined}
          aria-expanded={menu ? choosing !== null : undefined}
          onClick={(e) => {
            if (!menu) return askSettings('accounts')
            const fromKeys = e.detail === 0
            setChoosing((open) => (open ? null : { fromKeys }))
          }}
        >
          Accounts
        </button>
        {agent && (
          <AccountMenu
            open={choosing !== null && menu}
            fromKeys={choosing?.fromKeys ?? false}
            anchor={switcher}
            label="Continue in another account"
            agent={agent}
            accounts={others}
            value=""
            onPick={(id) => {
              if (!busy) goOnAs(id)
            }}
            others={elsewhere}
            onElsewhere={(other, id) => {
              if (!busy) goOnThere(other, id)
            }}
            onClose={(returnFocus) => {
              setChoosing(null)
              if (returnFocus) switcher.current?.focus()
            }}
          />
        )}
        <span className="yl-files__gap" />
        {agent && account && (
          <ResetButton agent={agent} account={account} className="yl-set__btn" ink={!nextName} />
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
        {agent && nextName && (
          <button
            className="yl-set__btn yl-limitc__next"
            data-ink=""
            disabled={busy}
            title={next ? nameOf(agent, next) : there && nameOf(there.agent, there.account)}
            onClick={() =>
              next ? goOnAs(next.id) : there && goOnThere(there.agent, there.account.id)
            }
          >
            Continue in {nextName}
          </button>
        )}
      </div>
    </section>
  )
}
