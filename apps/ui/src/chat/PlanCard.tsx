/**
 * A plan a turn in plan mode handed back (TasteCode's), drawn like the designer's wrap-up box
 * (WrapBox in items.tsx): the plan on a white card resting on its grey tray, and under it,
 * for the newest plan while nothing has been said since, "Build it" and "Revise". Build it
 * leaves plan mode and tells the agent to go ahead; Revise keeps plan mode on and puts you in
 * the chat box to say what to change.
 */
import { useRef } from 'react'
import type { ChatInfo, ChatItem } from '@yolren/contracts'
import { Markdown } from './Markdown'
import { PLAN_WORDS } from './plan'
import { withTier } from './setupTier'
import { sendMessage, setChatSetup } from './store'
import '../styles/features/plan.css'

type PlanText = Extract<ChatItem, { kind: 'text' }>

export function PlanCard({
  chat,
  item,
  info,
  ready,
  onRevise,
}: {
  chat: string
  item: PlanText
  info: ChatInfo | null
  /** The newest plan, the turn over and nothing said since: it can be built or changed. */
  ready: boolean
  /** Shown away from its chat (features/waiting): Revise goes on there. */
  onRevise?: () => void
}) {
  const box = useRef<HTMLElement>(null)
  const build = () => {
    if (!info) return
    setChatSetup(chat, { plan: false })
    sendMessage(chat, [{ text: PLAN_WORDS.buildMessage }], withTier({ ...info.setup, plan: false }))
  }
  const revise = () => {
    if (info?.setup.plan !== true) setChatSetup(chat, { plan: true })
    box.current
      ?.closest('.yl-page')
      ?.querySelector<HTMLElement>('.yl-chat__field')
      ?.focus({ preventScroll: true })
    onRevise?.()
  }
  return (
    <section
      ref={box}
      className="yl-wrap"
      aria-label={PLAN_WORDS.card}
      data-item={item.id}
      data-plan={item.plan}
    >
      <div className="yl-wrap__card">
        <div className="yl-say" data-live={item.live || undefined}>
          <Markdown text={item.text} chat={chat} />
        </div>
      </div>
      {ready && !item.live && (
        <div className="yl-wrap__tray">
          <span className="yl-wrap__ask">
            {item.plan === 'plain' ? PLAN_WORDS.plain : PLAN_WORDS.ask}
          </span>
          <button
            className="yl-set__btn"
            data-ink=""
            onClick={(e) => {
              if (e.detail > 1) return
              build()
            }}
          >
            {PLAN_WORDS.build}
          </button>
          <button className="yl-set__btn" onClick={revise}>
            {PLAN_WORDS.revise}
          </button>
        </div>
      )}
    </section>
  )
}
