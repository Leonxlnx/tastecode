/**
 * The accounts of a chat's agent, to go on in another one: opened by one press on whatever says which
 * account it is (the chat box, the chat's info, the card of a reached limit). It shows what the window
 * knows at once and asks for newer limits while it is open. Picking one only says which it is: the app
 * itself never changes an account.
 */
import { useEffect, useRef, type RefObject } from 'react'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { accountChoices } from '../../accountChoices'
import { readLimits, useNow } from '../../agents'
import { ChoiceMenu, type Action } from '../../ChoiceMenu'
import { accountCanReadLimits } from '../../engine/agents/limits'
import { ProfileIcon, StopIcon } from '../../icons'
import { askSettings } from '../../settingsAsk'
import { useLimitDisplay } from '../usage/limitDisplay'
import '../../styles/features/accounts.css'

export const ACCOUNT_WORDS = {
  /** Over the list while the agent works. */
  later: 'Takes over after this turn',
  now: 'Stop this turn and switch now',
  manage: 'Manage accounts',
} as const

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
  onNow,
  onPick,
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
    for (const account of accounts)
      if (accountCanReadLimits(agent, account)) readLimits(agent.id, account.id)
  }, [open, agent, accounts])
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
      width={372}
      toEnd={toEnd}
      twoLine
      choices={accountChoices(agent, accounts, display, now)}
      value={value}
      {...(working ? { heading: ACCOUNT_WORDS.later } : {})}
      actions={actions}
      onPick={onPick}
      onClose={onClose}
    />
  )
}
