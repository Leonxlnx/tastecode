import type { AgentLimit } from '@yolren/contracts'
import { resets } from '../../agents'
import { isElapsed } from '../../engine/agents/limits'
import { showLimit, type LimitDisplay } from './limitDisplay'

export function LimitBar({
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
  if (isElapsed(limit, now)) {
    return (
      <div className="yl-limit">
        <div className="yl-limit__top">
          <span title={limit.label}>{limit.label}</span>
          <span className="yl-limit__value">Unknown</span>
        </div>
        <span
          className="yl-limit__track"
          role="progressbar"
          aria-label={`${name}, ${limit.label}`}
          aria-valuetext="Reset passed, refresh to read"
          aria-valuemin={0}
          aria-valuemax={100}
        />
        <div className="yl-limit__resets">Reset passed · refresh to read</div>
      </div>
    )
  }
  const { percent, text, high } = showLimit(limit, display)
  return (
    <div className="yl-limit" data-high={high ? '' : undefined}>
      <div className="yl-limit__top">
        <span title={limit.label}>{limit.label}</span>
        <span className="yl-limit__value">{text}</span>
      </div>
      <span
        className="yl-limit__track"
        role="progressbar"
        aria-label={`${name}, ${limit.label}`}
        aria-valuenow={percent}
        aria-valuetext={text}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="yl-limit__fill" style={{ width: `${percent}%` }} />
      </span>
      <div className="yl-limit__resets">{resets(limit.resetsAt, now)}</div>
    </div>
  )
}
