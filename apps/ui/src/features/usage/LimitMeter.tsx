/**
 * A plan limit in two lines, as high as a name and the line under it: how full it is, as a thin bar and
 * a figure, then which one it is and when it starts over. Used where accounts stand under each other
 * (Settings › Accounts) and where one is picked (accountChoices.tsx), so the same limit looks the same.
 */
import type { AgentAccount, AgentLimit } from '@yolren/contracts'
import { resets, when } from '../../agents'
import { limitGroups } from '../../engine/agents/limit-words'
import { isElapsed, planLimits } from '../../engine/agents/limits'
import { showLimit, type LimitDisplay } from './limitDisplay'
import '../../styles/features/accounts.css'

/** How many limits a row has room for. */
const ROOM = 2

/** The limits a row shows of an account: those every chat counts against, in the agent's own order. */
export function rowLimits(limits: readonly AgentLimit[]): readonly AgentLimit[] {
  const shared = planLimits(limits)
  return (shared.length > 0 ? shared : limits).slice(0, ROOM)
}

/** The word a limit goes by: "5h", "Weekly", "Opus weekly". */
export function limitWord(limits: readonly AgentLimit[], limit: AgentLimit): string {
  for (const { family, limits: own } of limitGroups(limits)) {
    const found = own.find((one) => one.limit === limit)
    if (found) return family ? `${family} ${found.word}` : found.word
  }
  return limit.label
}

const small = (words: string) => words.charAt(0).toLowerCase() + words.slice(1)

/** When a full or a filling limit has room again. */
export function endsWord(limit: AgentLimit, now: number, full = false): string {
  if (isElapsed(limit, now)) return 'started over'
  if (full && limit.resetsAt) return `back ${when(limit.resetsAt, now, true)}`
  return small(resets(limit.resetsAt, now, true))
}

export function LimitMeter({
  name,
  account,
  limit,
  display,
  now,
}: {
  /** Whose it is, for a screen reader. */
  name: string
  account: Pick<AgentAccount, 'limits'>
  limit: AgentLimit
  display: LimitDisplay
  now: number
}) {
  const word = limitWord(account.limits, limit)
  const over = isElapsed(limit, now)
  const { percent, text, high } = over
    ? { percent: 0, text: '', high: false }
    : showLimit(limit, display)
  const ends = endsWord(limit, now, limit.percent >= 100)
  return (
    <span className="f-meter" data-high={high ? '' : undefined}>
      <span className="f-meter__top">
        <span
          className="f-meter__track"
          role="progressbar"
          aria-label={`${name}, ${limit.label}`}
          aria-valuemin={0}
          aria-valuemax={100}
          {...(over
            ? { 'aria-valuetext': 'Started over, not read again yet' }
            : { 'aria-valuenow': percent, 'aria-valuetext': text })}
        >
          <span style={{ width: `${percent}%` }} />
        </span>
        <span className="f-meter__value">{text}</span>
      </span>
      <span className="f-meter__ends" title={`${limit.label}${ends ? ` · ${ends}` : ''}`}>
        {word}
        {ends && ` · ${ends}`}
      </span>
    </span>
  )
}
