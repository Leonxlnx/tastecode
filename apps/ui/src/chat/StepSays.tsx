import { useEffect, useState } from 'react'
import { Clock } from '../features/subagents/parts'
import { took } from './store'
import type { Tool } from './items'

/** A step shorter than this says no time: nearly every read and search is. */
const TIME_FROM_MS = 2000

/** The time at a step's end: how long it runs, then how long it took. */
export function StepTime({ item }: { item: Tool }) {
  // A helper's row says its own.
  if (item.helper) return null
  if (item.state === 'running')
    return item.at === undefined ? null : (
      <span className="yl-tl__time">
        <Clock since={item.at} from={TIME_FROM_MS} />
      </span>
    )
  if (item.state === 'asking' || item.ms === undefined || item.ms < TIME_FROM_MS) return null
  return <span className="yl-tl__time">{took(item.ms)}</span>
}

const lastLine = (output: string) => {
  const end = output.trimEnd()
  return end.slice(end.lastIndexOf('\n') + 1).trim()
}

/** Whether a step has run for a while: only then its newest line shows, so a quick command
    never opens and shuts one under the reader's eyes. */
function useRunsLong(since: number | undefined): boolean {
  const [long, setLong] = useState(false)
  useEffect(() => {
    setLong(false)
    if (since === undefined) return
    const timer = setTimeout(() => setLong(true), Math.max(0, since + TIME_FROM_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [since])
  return long
}

/**
 * One quiet line under a closed step: why it failed, and while a command runs the newest line it
 * printed (whether it still does anything can be seen without opening it).
 */
export function StepSays({ item, open }: { item: Tool; open: boolean }) {
  const running = item.tool === 'run' && item.state === 'running'
  const long = useRunsLong(running ? item.at : undefined)
  const now = open
    ? undefined
    : item.state === 'failed'
      ? item.why
      : running && long && item.output
        ? lastLine(item.output)
        : undefined
  // Kept while the line folds away, so it doesn't go blank first.
  const [says, setSays] = useState(now)
  if (now && now !== says) setSays(now)
  if (!says) return null
  return (
    <div className="yl-acc" data-open={now ? true : undefined} inert={!now}>
      <div className="yl-acc__inner">
        <p className="yl-tl__says" data-mono={item.tool === 'run' || undefined}>
          {says}
        </p>
      </div>
    </div>
  )
}
