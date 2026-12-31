/**
 * Over a chat's box when its last turn failed: carry the chat on in another agent, as the
 * classic client offers after an error (App.tsx, "Continue elsewhere"; continue-account.ts).
 * The row offers to carry the chat on elsewhere; Choose… opens a menu of the other agents you
 * can use, each with the model it would start on; picking one starts a new chat there that
 * carries this one's conversation (`thread.start` with `continueFrom`) and sends your last
 * message again, and shows it in a tab of its own. This chat stays as it was. Where the
 * readings say the chat's account is full and another account of its agent has room
 * (accountRoom.ts), one press goes on there instead: this chat itself moves and carries on.
 */
import { useRef, useState } from 'react'
import type { ChatInfo, ChatItem, ChatSummary } from '@yolren/contracts'
import { accountOf, nameOf, shortNameOf, useAgents } from '../agents'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { ForkIcon } from '../icons'
import { carryEffort, modelById, modelKey, usable } from '../models'
import { ProviderLogo } from '../ProviderLogo'
import { sameSource } from '../engine/core/sources'
import { tierFor } from '../features/agentset/fast'
import { pickerModel, runnableMode } from './outgoing'
import { roomElsewhere } from './accountRoom'
import { asSent, type Said } from './again'
import { CONTINUE } from './resume'
import './tierResolver'
import { sendMessage, setChatSetup } from './store'
import '../styles/features/agentset.css'

/** Your last non-queued message, if the chat's last turn failed after it. */
export function failedAsk(items: ChatItem[]): Said | null {
  const turn = items.findLastIndex((item) => item.kind === 'turn')
  const said = items.findLastIndex((item) => item.kind === 'user' && !item.queued)
  const last = items[turn]
  if (last?.kind !== 'turn' || last.state !== 'failed' || said < 0 || said > turn) return null
  const user = items[said]
  if (user?.kind !== 'user') return null
  return user.parts.some((part) => !('text' in part) || part.text.trim()) ? user : null
}

export function ContinueRow({
  chat,
  info,
  items,
  onSay,
  onOpen,
}: {
  chat: ChatSummary | undefined
  info: ChatInfo | null | undefined
  items: ChatItem[]
  /** Sends to this chat. */
  onSay: (text: string) => void
  /** Shows the new chat (in a tab of its own). */
  onOpen: (chat: string) => void
}) {
  const { agents, known } = useAgents()
  const [open, setOpen] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const said = failedAsk(items)
  const others = chat ? usable(agents, known).filter((one) => !sameSource(one.id, chat.agent)) : []
  // The same agent on another of your accounts, where the readings say this one is full.
  const room = chat && info ? roomElsewhere(agents, chat.agent, info.account) : undefined
  const full = room && accountOf(room.agent, info?.account || room.agent.active)
  // After a restart, a failed chat with a held queue reports status 'queued', which maps to
  // 'idle' in the sidebar summary even though its last turn failed.
  const heldFailed =
    chat?.state === 'idle' && items.some((item) => item.kind === 'user' && item.queued)
  const shown =
    !!chat && (chat.state === 'failed' || heldFailed) && !!said && (others.length > 0 || !!room)

  const choices: Choice[] = others.map((provider) => {
    const model = provider.models.find((one) => one.default) ?? provider.models[0]!
    return {
      id: provider.id,
      label: provider.name,
      detail: model.name,
      icon: <ProviderLogo src={provider.logo} />,
    }
  })

  /** Where the new chat starts: an isolated worktree from this chat's branch when it has one,
      its shared checkout when running beside one, or its project/chat work folder otherwise. */
  const targetPlace = (source: ChatSummary) => ({
    cwd: source.branch
      ? source.cwd || source.work || ''
      : source.checkout || source.cwd || source.work || '',
    where: source.branch ? { isolate: true as const, base: source.branch } : undefined,
  })

  /** This chat itself goes on, in the account with room. */
  const goOn = () => {
    if (!chat || !room) return
    setChatSetup(chat.id, { account: room.account.id })
    onSay(CONTINUE)
  }

  const go = async (agent: string) => {
    const provider = others.find((one) => one.id === agent)
    const model = provider?.models.find((one) => one.default) ?? provider?.models[0]
    if (!chat || !said || !provider || !model) return
    const { cwd, where } = targetPlace(chat)
    // Its effort goes along as it does when another model is picked in the chat box.
    const { setup } = info ?? {}
    const from =
      setup && (pickerModel(setup.agent, setup.model) ?? modelKey(setup.agent, setup.model))
    const effort =
      from && setup?.effort
        ? carryEffort(setup.effort, modelById(from), model, chat.id)
        : (model.effort ?? '')
    const made = sendMessage(
      null,
      await asSent(chat.id, [said]),
      {
        agent: provider.id,
        model: model.model,
        effort,
        mode: runnableMode(provider.id, info?.setup.mode ?? 'ask'),
        ...tierFor(model.id),
      },
      cwd,
      undefined,
      undefined,
      where,
      undefined,
      chat.id,
    )
    onOpen(made)
  }

  return (
    <div className="yl-acc f-agentset-cont" data-open={shown || undefined} inert={!shown}>
      <div className="yl-acc__inner">
        <div className="yl-now" role="status">
          <span className="yl-now__mark f-agentset-cont__mark">
            <ForkIcon />
          </span>
          <span className="yl-now__doing">
            {room && full
              ? `${shortNameOf(room.agent, full)} is at its limit`
              : 'Carry this chat on in another agent'}
          </span>
          <span className="f-agentset-cont__gap" />
          {others.length > 0 && (
            <button
              ref={button}
              className="f-agentset-cont__go yl-hov"
              aria-label="Continue in another agent"
              aria-haspopup="menu"
              aria-expanded={open !== null}
              onClick={(e) => setOpen(open ? null : { fromKeys: e.detail === 0 })}
            >
              {room ? 'Other agent…' : 'Choose…'}
            </button>
          )}
          {room && (
            <button
              className="f-agentset-cont__go yl-hov"
              title={nameOf(room.agent, room.account)}
              onClick={goOn}
            >
              Continue in {shortNameOf(room.agent, room.account)}
            </button>
          )}
        </div>
      </div>
      <ChoiceMenu
        open={open !== null}
        fromKeys={open?.fromKeys ?? false}
        anchor={button}
        label="Continue in another agent"
        width={264}
        choices={choices}
        value=""
        twoLine
        onPick={(id) => {
          setOpen(null)
          void go(id)
        }}
        onClose={(returnFocus) => {
          setOpen(null)
          if (returnFocus) button.current?.focus()
        }}
      />
    </div>
  )
}
