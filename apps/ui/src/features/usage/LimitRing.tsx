/**
 * A limit of a plan as a ring that fills, its share inside it, its name and when it starts anew
 * beside it: a plan's limits stand next to each other in one row (Settings › Usage).
 */
import type { AgentLimit } from '@yolren/contracts'
import { resets } from '../../agents'
import { isElapsed } from '../../engine/agents/limits'
import { showLimit, type LimitDisplay } from './limitDisplay'

const R = 16
const ROUND = 2 * Math.PI * R

export function LimitRing({
  name,
  limit,
  display,
  now,
}: {
  name: string
  limit: AgentLimit
  display: LimitDisplay
  now: number
}) {
  const over = isElapsed(limit, now)
  const { percent, text, high } = showLimit(limit, display)
  const when = over ? 'Refresh to read it' : resets(limit.resetsAt, now)
  return (
    <div className="f-ring" data-high={(!over && high) || undefined}>
      <span
        className="f-ring__mark"
        role="progressbar"
        aria-label={`${name}, ${limit.label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={over ? undefined : percent}
        aria-valuetext={over ? 'Reset passed, refresh to read' : text}
        title={over ? undefined : text}
      >
        <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden>
          <circle cx="19" cy="19" r={R} />
          {!over && percent > 0 && (
            <circle
              className="f-ring__fill"
              cx="19"
              cy="19"
              r={R}
              style={{ strokeDasharray: `${(percent / 100) * ROUND} ${ROUND}` }}
            />
          )}
        </svg>
        <b>{over ? '–' : percent}</b>
      </span>
      <span className="f-ring__words">
        <span>{limit.label}</span>
        {/* A day and a time have no room for more words than their own. */}
        <span title={when}>{when.replace(/^Resets (?!in )/, '')}</span>
      </span>
    </div>
  )
}
