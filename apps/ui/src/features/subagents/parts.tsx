/**
 * What a helper's row in the chat and the Helpers tool share: its facts in a few words, the
 * clock of one that runs, and how long ago one ended.
 *
 * The clocks don't draw: one timer for all of them writes each one's text a second at a
 * time (only while the window is looked at), so a chat with helpers running doesn't render
 * anything for them as they go.
 *
 * Styles: styles/features/subagents.css (imported here, the one module both use).
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ChatHelper } from '@yolren/contracts'
import { count, took } from '../../chat/store'
import '../../styles/features/subagents.css'

const ticks = new Set<() => void>()
let clock: ReturnType<typeof setInterval> | undefined

/** One timer for every clock on screen, stopped when the last one goes. */
function onTick(listener: () => void): () => void {
  ticks.add(listener)
  clock ??= setInterval(() => {
    if (document.visibilityState === 'hidden') return
    for (const tick of ticks) tick()
  }, 1000)
  return () => {
    ticks.delete(listener)
    if (ticks.size > 0 || clock === undefined) return
    clearInterval(clock)
    clock = undefined
  }
}

/** How long since `since`, ticking: "8s", "1m 12s". `from`: says nothing before it has run
    this long. */
export function Clock({ since, from = 0 }: { since: number; from?: number }) {
  const text = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const draw = () => {
      const ms = Date.now() - since
      if (text.current) text.current.textContent = ms < from ? '' : took(ms)
    }
    draw()
    return onTick(draw)
  }, [since, from])
  return <span ref={text} className="f-subagents-clock" />
}

/** "just now", "3m ago", "2h ago", "4d ago" (Background tasks' words). */
export function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

const plural = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? '' : 's'}`

/** How many steps it took so far, as a chat's own are counted: "3 steps". */
export const stepsOf = (helper: ChatHelper) => (helper.tools ? plural(helper.tools, 'step') : '')

/** Its work in numbers: "3 steps · 5.2k tokens". */
export function workOf(helper: ChatHelper): string[] {
  return [stepsOf(helper), helper.tokens ? `${count(helper.tokens)} tokens` : ''].filter(Boolean)
}

/** Why a failed helper failed: its report (the error it ended on), whole and its first line
    with words in it; nothing for one that didn't fail or said nothing. */
export function failureOf(helper: ChatHelper): { line: string; whole: string } | undefined {
  if (helper.state !== 'failed') return undefined
  const whole = helper.report?.trim()
  const line = firstLine(whole)
  return whole && line ? { line, whole } : undefined
}

const firstLine = (text: string | undefined) =>
  text
    ?.split(/\r?\n/)
    .map((one) => one.trim())
    .find(Boolean)

/** What one at work does at this moment: how it says so itself ("Reading rows.ts"), else by the
    tool it is on. One that says neither (it may think or write for minutes) is at work. */
export const doingNow = (helper: ChatHelper) => firstLine(helper.report) ?? helper.now ?? 'Working'

/** Its name, or what to call one that has none. */
export const nameOf = (helper: ChatHelper) => helper.name || 'Subagent'

/** What its row is about: what it was asked to do, else its name. */
export const titleOf = (helper: ChatHelper) => helper.task || nameOf(helper)

export const STATE_WORDS: Record<ChatHelper['state'], string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
}

/** One that starts by itself once there is room for it. */
export const QUEUED = 'Waiting its turn'

/** Words with ` · ` between them (some of them drawn, like a clock). */
export function Joined({ parts }: { parts: ReactNode[] }) {
  return parts.flatMap((part, i) => (i === 0 ? [part] : [' · ', part]))
}

/**
 * At the end of the row of the call that started a helper, in the chat: Background when the
 * agent went on without it, Needs you while it waits for you, then its name, its work and
 * its time (ticking while it runs).
 */
export function HelperMeta({ helper }: { helper: ChatHelper }) {
  const running = helper.state === 'running'
  const time = helper.queued ? (
    QUEUED
  ) : running ? (
    <Clock key="time" since={helper.at} />
  ) : helper.ms !== undefined && helper.ms >= 1000 ? (
    took(helper.ms)
  ) : null
  const name = helper.name && (
    <span key="name" className="f-subagents-who">
      {helper.name}
    </span>
  )
  const parts: ReactNode[] = [name, ...workOf(helper), time].filter(
    (part) => part !== undefined && part !== null && part !== '',
  )
  return (
    <span className="f-subagents-meta">
      {helper.background && <span className="yl-set__tag">Background</span>}
      {running && helper.needs && <span className="f-subagents-needs">Needs you</span>}
      {parts.length > 0 && (
        <span className="f-subagents-facts">
          <Joined parts={parts} />
        </span>
      )}
    </span>
  )
}
