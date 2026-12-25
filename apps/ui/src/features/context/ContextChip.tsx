import type { ChatInfo } from '@yolren/contracts'
import { count } from '../../chat/store'
import { Tip } from '../../Tip'

/** From how full on the chat's header says so. Below it there is nothing to do about it. */
const SAYS_FROM = 70

/** How full a chat's context is, in whole percent; null while there is nothing to say. */
export function fullness(context: ChatInfo['context']): number | null {
  if (!context || context.max <= 0) return null
  const full = Math.min(100, Math.round((context.used / context.max) * 100))
  return full >= SAYS_FROM ? full : null
}

/** A ring filled as far as the context is. */
function Ring({ full }: { full: number }) {
  return (
    <svg className="nd-icon" width={14} height={14} viewBox="0 0 16 16" aria-hidden>
      <g fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="8" cy="8" r="5.75" opacity="0.3" />
        <circle
          cx="8"
          cy="8"
          r="5.75"
          pathLength={100}
          strokeDasharray={`${full} 100`}
          transform="rotate(-90 8 8)"
        />
      </g>
    </svg>
  )
}

/**
 * In a chat's header once its context fills up: soon the agent shortens the conversation, so it
 * is time to finish or to start anew. A press opens Chat info, which has the numbers.
 */
export function ContextChip({
  context,
  onInfo,
}: {
  context: ChatInfo['context']
  onInfo: () => void
}) {
  const full = fullness(context)
  if (full === null || !context) return null
  return (
    <button
      className="yl-thread__chip yl-hov"
      aria-label={`This chat’s memory: ${full}% full`}
      onClick={onInfo}
    >
      <Ring full={full} />
      <span className="yl-thread__name">{full}% full</span>
      <Tip label={`This chat’s memory: ${count(context.used)} of ${count(context.max)} tokens`} />
    </button>
  )
}
