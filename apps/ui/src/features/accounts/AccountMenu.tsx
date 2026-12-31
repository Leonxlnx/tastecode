/**
 * The accounts a chat can go on in: those of its agent first, then those of every other agent you can
 * use. Opened by one press on whatever says which account it is (the chat box, the chat's info, the
 * card of a reached limit). It shows what the window knows at once and asks for newer limits while it
 * is open. Picking one only says which it is: the app itself never changes an account.
 */
import { useEffect, useRef, type RefObject } from 'react'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { accountChoices, accountKey } from '../../accountChoices'
import { readLimits, useNow } from '../../agents'
import { ChoiceMenu, type Action } from '../../ChoiceMenu'
import { accountCanReadLimits } from '../../engine/agents/limits'
import { ProfileIcon, StopIcon } from '../../icons'
import { askSettings } from '../../settingsAsk'
import { useLimitDisplay } from '../usage/limitDisplay'
import type { Elsewhere } from './elsewhere'
import '../../styles/features/accounts.css'

export const ACCOUNT_WORDS = {
  /** Over the list while the agent works. */
  later: 'Takes over after this turn',
  now: 'Stop this turn and switch now',
  manage: 'Manage accounts',
} as const

const NONE: readonly Elsewhere[] = []

export function AccountMenu({
  open,
  fromKeys,
  anchor,
  label,
  agent,
  accounts,
  value,
  working = false,
  toEnd = false,
  others = NONE,
  onNow,
  onPick,
  onElsewhere,
  onClose,
}: {
  open: boolean
  fromKeys: boolean
  anchor: RefObject<HTMLElement | null>
  label: string
  agent: Agent
  /** The ones to pick from, in their order. */
  accounts: readonly AgentAccount[]
  /** The one it is on, or goes to next. */
  value: string
  /** A turn is under way: it ends on the account it began on. */
  working?: boolean
  toEnd?: boolean
  /** Ends the turn and goes on in the picked one: offered once one was picked meanwhile. */
  onNow?: (() => void) | undefined
  onPick: (account: string) => void
  /** The other agents with their accounts (elsewhere.ts), under its own. */
  others?: readonly Elsewhere[]
  onElsewhere?: (agent: Agent, account: string) => void
  onClose: (returnFocus: boolean, picked?: boolean) => void
}) {
  const now = useNow()
  const display = useLimitDisplay()
  /** Asked for once each time it opens. */
  const read = useRef(false)
  useEffect(() => {
    if (!open) {
      read.current = false
      return
    }
    if (read.current) return
    read.current = true
    for (const one of [{ agent, accounts }, ...others])
      for (const account of one.accounts)
        if (accountCanReadLimits(one.agent, account)) readLimits(one.agent.id, account.id)
  }, [open, agent, accounts, others])
  const actions: Action[] = [
    ...(onNow
      ? [{ id: 'now', label: ACCOUNT_WORDS.now, icon: <StopIcon />, onSelect: onNow }]
      : []),
    {
      id: 'manage',
      label: ACCOUNT_WORDS.manage,
      icon: <ProfileIcon />,
      onSelect: () => askSettings('accounts'),
    },
  ]
  return (
    <ChoiceMenu
      open={open}
      fromKeys={fromKeys}
      anchor={anchor}
      label={label}
      width={384}
      toEnd={toEnd}
      twoLine
      choices={[{ agent, accounts }, ...others].flatMap((one) =>
        accountChoices(one.agent, one.accounts, display, now, others.length > 0),
      )}
      value={value && accountKey(agent.id, value)}
      {...(working ? { heading: ACCOUNT_WORDS.later } : {})}
      actions={actions}
      onPick={(key) => {
        const own = accounts.find((one) => accountKey(agent.id, one.id) === key)
        if (own) return onPick(own.id)
        for (const there of others)
          for (const one of there.accounts)
            if (accountKey(there.agent.id, one.id) === key) onElsewhere?.(there.agent, one.id)
      }}
      onClose={onClose}
    />
  )
}
