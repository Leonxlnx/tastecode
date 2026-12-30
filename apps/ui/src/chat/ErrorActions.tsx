/**
 * Over a chat's box when its last turn failed: carry the chat on in another agent, as the
 * classic client offers after an error (App.tsx, "Continue elsewhere"; continue-account.ts).
 * The row offers to carry the chat on elsewhere; Choose… opens a menu of the other agents you
 * can use, each with the model it would start on; picking one starts a new chat there that
 * carries this one's conversation (`thread.start` with `continueFrom`) and sends your last
 * message again, and shows it in a tab of its own. This chat stays as it was. Where the
 * readings say the chat's account is full and another account of its agent has room
 * (accountRoom.ts), the menu first offers that: this chat itself moves there and carries on.
 */
import { useRef, useState } from 'react'
import type { ChatInfo, ChatItem, ChatSummary } from '@yolren/contracts'
import { logoFor, nameOf, useAgents } from '../agents'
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

/** The menu's choice for the same agent on another account (agent ids never start so). */
const ACCOUNT_CHOICE = ':account'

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
  // After a restart, a failed chat with a held queue reports status 'queued', which maps to
  // 'idle' in the sidebar summary even though its last turn failed.
  const heldFailed =
    chat?.state === 'idle' && items.some((item) => item.kind === 'user' && item.queued)
  const shown =
    !!chat && (chat.state === 'failed' || heldFailed) && !!said && (others.length > 0 || !!room)

  // The model it carries on with: the chat's own, by the name its agent gives it.
  const ownModel = room?.agent.models?.find((one) => one.id === info?.setup.model)?.name
  const own: Choice[] = room
    ? [
        {
          id: ACCOUNT_CHOICE,
          label: `Continue on ${nameOf(room.agent, room.account)}`,
          ...(ownModel ? { detail: ownModel } : {}),
          icon: <ProviderLogo src={logoFor(room.agent)} />,
        },
      ]
    : []
  const choices: Choice[] = own.concat(
    others.map((provider) => {
      const model = provider.models.find((one) => one.default) ?? provider.models[0]!
      return {
        id: provider.id,
        label: provider.name,
        detail: model.name,
        icon: <ProviderLogo src={provider.logo} />,
      }
    }),
  )

  /** Where the new chat starts: an isolated worktree from this chat's branch when it has one,
      its shared checkout when running beside one, or its project/chat work folder otherwise. */
  const targetPlace = (source: ChatSummary) => ({
    cwd: source.branch
      ? source.cwd || source.work || ''
      : source.checkout || source.cwd || source.work || '',
    where: source.branch ? { isolate: true as const, base: source.branch } : undefined,
  })

  const go = async (agent: string) => {
    if (agent === ACCOUNT_CHOICE) {
      if (!chat || !room) return
      setChatSetup(chat.id, { account: room.account.id })
      return onSay(CONTINUE)
    }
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
            {others.length > 0
              ? 'Carry this chat on in another agent'
              : 'Carry this chat on in another account'}
          </span>
          <span className="f-agentset-cont__gap" />
          <button
            ref={button}
            className="f-agentset-cont__go yl-hov"
            aria-label="Continue in another agent"
            aria-haspopup="menu"
            aria-expanded={open !== null}
            onClick={(e) => setOpen(open ? null : { fromKeys: e.detail === 0 })}
          >
            Choose…
          </button>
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
