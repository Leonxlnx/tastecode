import { Fragment, useEffect, useSyncExternalStore } from 'react'
import type { AgentId, ChatInfo } from '@yolren/contracts'
import {
  accountOf,
  logoFor,
  planName,
  readLimits,
  resets,
  shortNameOf,
  useAgents,
  useNow,
} from './agents'
import { toneOf } from './logo-tones'
import { limitGroups } from './engine/agents/limit-words'
import { accountCanReadLimits, isElapsed, lastReset } from './engine/agents/limits'
import { sameSource } from './engine/core/sources'
import { showLimit, useLimitDisplay } from './features/usage/limitDisplay'
import { CloseIcon } from './pages/NavIcons'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const HIGH = 80
const GOALS_KEY = 'yolren.chat.goals'

type Goal = { text: string; at: number }

function readGoals(): Record<string, Goal> {
  try {
    return JSON.parse(localStorage.getItem(GOALS_KEY) ?? '{}') as Record<string, Goal>
  } catch {
    return {}
  }
}

let goals = readGoals()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useGoal = (chat: string | null) =>
  useSyncExternalStore(subscribe, () => (chat ? (goals[chat] ?? null) : null))

export function keepGoal(chat: string, text: string | null) {
  goals = { ...goals }
  if (text) goals[chat] = { text, at: Date.now() }
  else delete goals[chat]
  try {
    localStorage.setItem(GOALS_KEY, JSON.stringify(goals))
  } catch {}
  for (const listener of listeners) listener()
}

export function Close({ onClose, label }: { onClose: () => void; label: string }) {
  return (
    <button type="button" className="yl-over__close yl-hov" aria-label={label} onClick={onClose}>
      <CloseIcon size={12} />
    </button>
  )
}

export function StatusBand({
  agent: agentId,
  account,
  info,
  onClose,
}: {
  agent: AgentId
  account: string
  info: ChatInfo | null
  onClose: () => void
}) {
  const now = useNow()
  const display = useLimitDisplay()
  const agent = useAgents().agents.find((one) => one.id === agentId || sameSource(one.id, agentId))
  const on = agent && accountOf(agent, account || agent.active)
  // Shows the account's limits: request a non-forced visible read once per account, and again
  // once one of its windows has started over (the server reuses fresh cached values within its interval and fills missing/stale rows).
  const readable = agent && on && accountCanReadLimits(agent, on) ? on.id : undefined
  const source = agent?.id
  const reset = on ? lastReset(on, now) : 0
  useEffect(() => {
    if (source !== undefined && readable !== undefined) readLimits(source, readable)
  }, [source, readable, reset])
  const context = info?.context
  const full = context && context.max ? Math.round((context.used / context.max) * 100) : null
  const logo = `url("${logoFor(agent)}")`
  return (
    <div className="yl-chat__top" role="status" aria-label="Status">
      <span
        className="yl-top__item yl-top__who"
        title={on && agent && on.id !== agent.active ? 'This chat only' : 'Account in use'}
      >
        <span
          className="yl-logo"
          data-tone={toneOf(logoFor(agent))}
          style={{ maskImage: logo, WebkitMaskImage: logo }}
        />
        <span className="yl-top__name">{on && agent ? shortNameOf(agent, on) : 'No account'}</span>
        {on?.plan && <span className="yl-top__plan">{planName(on.plan)}</span>}
      </span>
      {on &&
        limitGroups(on.limits).map(({ family, limits }) => (
          <Fragment key={family}>
            {family && <span className="yl-top__item yl-top__family">{family}</span>}
            {limits.map(({ limit, word }) => {
              // A limit of one model beside those of the plan: the first to go in a narrow chat.
              const part = !family && limit.kind === 'model'
              // The share it had before its reset says nothing any more (LimitBar.tsx).
              if (isElapsed(limit, now))
                return (
                  <span
                    key={limit.id}
                    className="yl-top__item"
                    data-part={part || undefined}
                    title={`${limit.label}: reset passed`}
                  >
                    <svg className="yl-top__ring" viewBox="0 0 16 16" aria-hidden>
                      <circle cx="8" cy="8" r="6" pathLength={100} />
                    </svg>
                    <span className="yl-top__quiet">{word}</span>
                    <span className="yl-top__value">Unknown</span>
                  </span>
                )
              const { percent, text, high } = showLimit(limit, display)
              return (
                <span
                  key={limit.id}
                  className="yl-top__item"
                  data-high={high || undefined}
                  data-part={(part && !high) || undefined}
                  title={`${limit.label}: ${text}. ${resets(limit.resetsAt, now)}`.trim()}
                >
                  <svg className="yl-top__ring" viewBox="0 0 16 16" aria-hidden>
                    <circle cx="8" cy="8" r="6" pathLength={100} />
                    {percent > 0 && (
                      <circle
                        cx="8"
                        cy="8"
                        r="6"
                        pathLength={100}
                        style={{ strokeDasharray: `${percent} 100` }}
                      />
                    )}
                  </svg>
                  <span className="yl-top__quiet">{word}</span>
                  <span className="yl-top__value">
                    {percent}%<span className="yl-sr"> {display}</span>
                  </span>
                </span>
              )
            })}
          </Fragment>
        ))}
      {on && on.limits.length === 0 && (
        <span className="yl-top__item yl-top__quiet">
          {on.metered ? 'Billed by use' : 'Limits not read yet'}
        </span>
      )}
      <span className="yl-top__gap" />
      {full !== null && (
        <span className="yl-top__item" data-high={full >= HIGH || undefined}>
          <span className="yl-top__quiet">Context</span>
          <span className="yl-top__value">{full}%</span>
        </span>
      )}
      <Close onClose={onClose} label="Close status" />
    </div>
  )
}

export function GoalCard({ goal, onClear }: { goal: Goal; onClear: () => void }) {
  const now = useNow()
  const mins = Math.round((now - goal.at) / 60_000)
  return (
    <div className="yl-over" role="note" aria-label="Goal">
      <div className="yl-over__card">
        <div className="yl-over__head">
          <span className="yl-over__target" aria-hidden />
          <span className="yl-over__label">Goal</span>
          <Close onClose={onClear} label="Clear the goal" />
        </div>
        <p className="yl-over__goal">{goal.text}</p>
      </div>
      <div className="yl-over__tray">
        <span>
          Set{' '}
          {mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)}h ago`}
        </span>
        <span>The agent was told once</span>
      </div>
    </div>
  )
}
