/** The account a chat runs as, in the chat's info: pressed, the others to go on in. */
import { useRef, useState } from 'react'
import type { Agent, AgentId, ChatInfo } from '@yolren/contracts'
import { accountOf, nameOf, shortNameOf } from '../../agents'
import { setChatSetup } from '../../chat/store'
import { ChevronIcon } from '../../pages/NavIcons'
import { AccountMenu } from './AccountMenu'
import { pickable, setupThere, useElsewhere } from './elsewhere'

export function InfoAccount({
  chat,
  agent,
  info,
  working,
  on,
}: {
  chat: string
  agent: Agent
  info: ChatInfo
  working: boolean
  /** The agent the chat is on, where the next message takes it to `agent`: the account it is on is
      none of that one's. */
  on?: AgentId | undefined
}) {
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const others = useElsewhere(agent.id, true)
  const now = (on ? info.nextAccount : info.account) || agent.active
  const next = info.nextAccount || now
  const account = accountOf(agent, next)
  if (!account) return null
  const accounts = agent.can?.accounts !== false ? pickable(agent) : []
  if (accounts.length < 2 && others.length === 0) return nameOf(agent, account)
  const later = working && next !== now
  return (
    <>
      <button
        ref={button}
        type="button"
        className="yl-info__link f-info-account"
        aria-label={`Account: ${nameOf(agent, account)}`}
        title={nameOf(agent, account)}
        aria-haspopup="dialog"
        aria-expanded={menu !== null}
        onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
      >
        <span>
          {shortNameOf(agent, account)}
          {later && ' after this turn'}
        </span>
        <ChevronIcon size={12} />
      </button>
      <AccountMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        label="Account for this chat"
        toEnd
        agent={agent}
        accounts={accounts}
        others={others}
        value={next}
        working={working}
        onNow={later ? () => setChatSetup(chat, { account: next, accountWhen: 'now' }) : undefined}
        onPick={(id) => {
          if (id !== next) setChatSetup(chat, { account: id })
        }}
        onElsewhere={(there, id) => {
          const setup = setupThere(chat, info.setup, there, id, on)
          if (setup) setChatSetup(chat, setup)
        }}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
