/**
 * The usage history as the window knows it (Settings › Usage): the period shown, its figures,
 * what's under way. A small store outside React, read with useUsage(), fed by the engine's
 * `usage.state` (engine/usage/service.ts), which answers from TasteCode's server. The page
 * watches while it's up (`watchUsage`) and lets go when it leaves (`unwatchUsage`), so the
 * engine reads on its own only while someone looks.
 *
 * Without a server to ask (a plain browser with no engine) there's no usage history, and
 * Settings leaves Usage out (`usageAvailable`).
 */
import { useSyncExternalStore } from 'react'
import type { UsagePeriod, UsageState } from '@yolren/contracts'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty and never ask again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** Usage comes from TasteCode's server: without one there's nothing to show. */
export const usageAvailable = host.engine

const KEY = 'yolren.usage.period'
const PERIODS: UsagePeriod[] = ['7d', '30d', '90d', '365d', 'all']

/** The period picked last time, or the last 30 days. */
function keptPeriod(): UsagePeriod {
  try {
    const kept = localStorage.getItem(KEY) as UsagePeriod | null
    return kept && PERIODS.includes(kept) ? kept : '30d'
  } catch {
    return '30d'
  }
}

let state: UsageState = { period: keptPeriod(), reading: usageAvailable }
const listeners = new Set<() => void>()

if (usageAvailable) {
  host.on((message) => {
    if (message.type !== 'usage.state') return
    state = message.usage
    for (const listener of listeners) listener()
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useUsage = () => useSyncExternalStore(subscribe, () => state)

/** Shows a period (the one kept, if none is named) until `unwatchUsage`. */
export function watchUsage(period: UsagePeriod = state.period) {
  if (!usageAvailable) return
  try {
    localStorage.setItem(KEY, period)
  } catch {
    // Not kept: the next start shows the last 30 days.
  }
  host.send({ type: 'usage.watch', period })
}

export const unwatchUsage = () => usageAvailable && host.send({ type: 'usage.unwatch' })
export const refreshUsage = () => host.send({ type: 'usage.refresh' })
export const rebuildUsage = () => host.send({ type: 'usage.rebuild' })
