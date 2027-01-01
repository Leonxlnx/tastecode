/**
 * What makes a visual more than one drawing: several small ones side by side as tiles (`mix`), a
 * line in large type (`headline`), a time that runs down (`countdown`), and the buttons any visual
 * can end with (`do`). An agent writes only the data; where a tile goes and how large it is follows
 * from what the tiles hold, so no two answers need look alike and none costs more words.
 */
import { useContext, useEffect, useState } from 'react'
import { TaskDoneIcon } from '../icons'
import { reply, VisualAnswer, words } from './visualKit'
import type { Spec } from './visualSpec'
import '../styles/features/visual-mix.css'

const count = (spec: Spec) => (Array.isArray(spec['items']) ? spec['items'].length : 0)

/** How many entries of a kind still read well in half the width. Every other kind takes all of it. */
const HALF: Record<string, number> = {
  headline: 1,
  countdown: 1,
  gauge: 1,
  callout: 1,
  ring: 2,
  stats: 2,
  donut: 4,
  progress: 4,
  delta: 2,
  checks: 5,
  checklist: 5,
  facts: 5,
  tags: 12,
  heat: 91,
}

export type Place = 'half' | 'whole' | 'tall'

/**
 * Where each tile goes, in the agent's order, with no hole in any row. Small ones next to each
 * other fill the width in twos; of three, the first stands as high as the two beside it.
 */
export function places(items: readonly Spec[]): Place[] {
  const out: Place[] = []
  const small = (at: number) =>
    at < items.length && count(items[at]!) <= (HALF[items[at]!.type] ?? -1)
  for (let at = 0; at < items.length;) {
    let end = at
    while (small(end)) end++
    let run = end - at
    if (run === 0) {
      out.push('whole')
      at++
      continue
    }
    at = end
    if (run % 2 === 1) {
      out.push(...(run === 1 ? (['whole'] as const) : (['tall', 'half', 'half'] as const)))
      run -= run === 1 ? 1 : 3
    }
    for (; run > 0; run--) out.push('half')
  }
  return out
}

export function Headline({ spec }: { spec: Spec }) {
  return (
    <div className="yl-vis__lead">
      <div className="yl-vis__lead-head">{words(spec['head'])}</div>
      {words(spec['text']) && <div className="yl-vis__lead-text">{words(spec['text'])}</div>}
    </div>
  )
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** The time left in the two largest units that say something: "3 days", "27 h 40 min", "4 min". */
export function timeLeft(ms: number): string {
  if (ms <= 0) return 'Now'
  const minutes = Math.ceil(ms / MINUTE)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours >= 48) return `${Math.round(hours / 24)} days`
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
}

export function Countdown({ spec }: { spec: Spec }) {
  const until = Date.parse(words(spec['until']))
  const from = Date.parse(words(spec['from']))
  const [now, setNow] = useState(Date.now)
  const over = now >= until
  useEffect(() => {
    if (over) return
    const timer = setInterval(() => setNow(Date.now()), Math.min(HOUR, MINUTE / 4))
    return () => clearInterval(timer)
  }, [over])
  const part = from < until ? Math.min(1, Math.max(0, (now - from) / (until - from))) : undefined
  return (
    <div className="yl-vis__clock">
      <span className="yl-vis__big" role="timer">
        {timeLeft(until - now)}
      </span>
      {words(spec['label']) && <span className="yl-vis__detail">{words(spec['label'])}</span>}
      {part !== undefined && (
        <span className="yl-vis__track" aria-hidden>
          <span className="yl-vis__fill" style={{ width: `${part * 100}%` }} />
        </span>
      )}
    </div>
  )
}

/** Up to three buttons; the one pressed goes into the chat as what the person says. After that only
    its words stay, and none once the person has said anything else. */
export function Actions({ labels }: { labels: readonly string[] }) {
  const answer = useContext(VisualAnswer)
  const [picked, setPicked] = useState<string>()
  const chosen = picked ?? labels.find((label) => label === answer?.trim())
  if (chosen !== undefined)
    return (
      <div className="yl-vis__do">
        <span className="yl-vis__did">
          <TaskDoneIcon size={14} />
          {chosen}
        </span>
      </div>
    )
  if (answer !== undefined) return null
  return (
    <div className="yl-vis__do">
      {labels.map((label, i) => (
        <button
          key={label}
          type="button"
          className={i === 0 ? 'yl-vis__send' : 'yl-vis__other yl-hov'}
          onClick={(e) => {
            reply(e.currentTarget, { text: label })
            setPicked(label)
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
