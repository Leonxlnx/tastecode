/**
 * Settings › General › Tabs: the side of a tab its close button comes in on. It is kept on the
 * root as `data-tab-close`, so one rule set (styles/features/tab-pages.css) serves the window's
 * tabs, the right panel's and the terminals'. The right is how the tabs are drawn without it.
 */
import { useSyncExternalStore } from 'react'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type CloseSide = 'left' | 'right'

const KEY = 'yolren.tabClose'
const listeners = new Set<() => void>()

function read(): CloseSide {
  try {
    return localStorage.getItem(KEY) === 'left' ? 'left' : 'right'
  } catch {
    return 'right'
  }
}

let current = read()

function mark() {
  const root = document.documentElement
  if (current === 'left') root.dataset['tabClose'] = 'left'
  else delete root.dataset['tabClose']
}

function update(next: CloseSide) {
  if (next === current) return
  current = next
  mark()
  for (const listener of listeners) listener()
}

/** Marks the root before anything is drawn, and follows a change made in another window. */
export function startCloseSide() {
  mark()
  addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) update(read())
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCloseSide = () => useSyncExternalStore(subscribe, () => current)

export function setCloseSide(next: CloseSide) {
  try {
    localStorage.setItem(KEY, next)
  } catch {}
  update(next)
}
