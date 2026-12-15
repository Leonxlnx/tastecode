import { useRef, useState } from 'react'
import type { ChatInfo } from '@yolren/contracts'
import { ChoiceMenu } from '../ChoiceMenu'
import { CollapseIcon } from '../icons'
import { Tip } from '../Tip'
import { contextLevel, contextShare, LEVEL_WORDS, tokens } from '../engine/chat/context-level'

/** What Compact does, said where it is offered. */
export const COMPACT_SENTENCE =
  'The agent replaces the conversation so far with a short summary and carries on from it. Details it leaves out are gone from its memory.'

/**
 * How full the chat's context is, by the chat box: a ring, its words and figures on hover or
 * focus. Only from the agent's own readings (`ChatInfo.context`): an agent that reports none
 * gets nothing here, rather than a guess. Where the agent can be asked to compact
 * (`ChatInfo.can.compact`), the ring opens a menu with that one action.
 */
export function ContextMeter({
  info,
  busy,
  onCompact,
}: {
  info: ChatInfo | null | undefined
  busy: boolean
  onCompact: () => void
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const context = info?.context
  if (!context || !(context.max > 0)) return null

  const share = contextShare(context)
  const level = contextLevel(share)
  const figures = `${tokens(context.used)} of ${tokens(context.max)} tokens · ${share}%`
  const words = `${LEVEL_WORDS[level]} · ${figures}`
  const ring = (
    <svg className="yl-top__ring" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6" pathLength={100} />
      <circle
        cx="8"
        cy="8"
        r="6"
        pathLength={100}
        style={{ strokeDasharray: `${Math.max(2, share)} 100` }}
      />
    </svg>
  )

  if (info?.can?.compact !== true)
    return (
      <span
        className="yl-chat__chip yl-chat__ctx"
        data-level={level}
        role="img"
        tabIndex={0}
        aria-label={`Context: ${words}`}
      >
        {ring}
        <Tip label={`Context: ${words}`} above wide />
      </span>
    )

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="yl-chat__chip yl-chat__ctx"
        data-level={level}
        aria-label={`Context: ${words}`}
        aria-haspopup="dialog"
        aria-expanded={menu ? true : undefined}
        onClick={(e) => {
          const fromKeys = e.detail === 0
          setMenu((open) => (open ? null : { fromKeys }))
        }}
      >
        {ring}
        {!menu && <Tip label={`Context: ${words}`} above wide />}
      </button>
      <ChoiceMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={anchor}
        label="Context"
        heading={`Context · ${words}`}
        width={300}
        choices={[]}
        value=""
        actions={[
          {
            id: 'compact',
            label: busy ? 'Compact when this turn ends' : 'Compact now',
            icon: <CollapseIcon />,
            confirm: { detail: COMPACT_SENTENCE, verb: 'Compact' },
            onSelect: () => {
              setMenu(null)
              onCompact()
            },
          },
        ]}
        onPick={() => {}}
        onClose={() => setMenu(null)}
      />
    </>
  )
}
