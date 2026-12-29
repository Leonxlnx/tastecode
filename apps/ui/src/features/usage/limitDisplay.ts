import { savePreference } from '../../engine/preferences'
import { useSyncExternalStore } from 'react'
import type { AgentLimit } from '@yolren/contracts'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type LimitDisplay = 'used' | 'remaining'

const KEY = 'yolren.usage.limitDisplay'
const listeners = new Set<() => void>()

function read(): LimitDisplay {
  try {
    return localStorage.getItem(KEY) === 'remaining' ? 'remaining' : 'used'
  } catch {
    return 'used'
  }
}

let current = read()

function update(next: LimitDisplay) {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) update(read())
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useLimitDisplay = () => useSyncExternalStore(subscribe, () => current)

export function setLimitDisplay(next: LimitDisplay) {
  try {
    localStorage.setItem(KEY, next)
  } catch {}
  savePreference({ limitDisplay: next })
  update(next)
}

export function showLimit(limit: AgentLimit, display: LimitDisplay) {
  const used = Math.min(100, Math.max(0, Math.round(limit.percent)))
  const percent = display === 'remaining' ? 100 - used : used
  return {
    percent,
    text: `${percent}% ${display === 'remaining' ? 'left' : 'used'}`,
    high: limit.percent >= 80,
  }
}
