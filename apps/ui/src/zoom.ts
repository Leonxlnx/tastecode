/**
 * The window's zoom (the user's ask: "a small way to zoom in, to take a better look"): ⌘=
 * or ⌘+ in, ⌘- out, ⌘0 back to 100% (Ctrl on Windows and Linux), in Chrome's steps. It's
 * the page's own zoom (the preload's webFrame), so everything is laid out again at that
 * size and stays sharp; kept in `yolren.zoom`. A plain browser zooms itself: nothing here
 * then. (No ⌘ + wheel: a wheel listener that can cancel makes every scroll wait on the
 * page's main thread.)
 */
import { useSyncExternalStore } from 'react'

const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const KEY = 'yolren.zoom'

/** The level, the way it last went (1 in, -1 out) and how many times it has changed (the
    pill shows on each). */
export type Zoom = { level: number; dir: 1 | -1; changes: number }

let state: Zoom = { level: 1, dir: 1, changes: 0 }
const listeners = new Set<() => void>()

const bridge = () => window.yolren?.zoom

/** Whether the window can be zoomed from here (the desktop app). */
export const canZoom = () => !!bridge()

/** The kept level, put on the window as it starts. */
export function startZoom() {
  const zoom = bridge()
  if (!zoom) return
  let kept = 1
  try {
    kept = Number(localStorage.getItem(KEY) ?? 1)
  } catch {
    // Unreadable: 100%.
  }
  if (!STEPS.includes(kept)) kept = 1
  state = { ...state, level: kept }
  zoom.set(kept)
}

function zoomTo(level: number) {
  const zoom = bridge()
  if (!zoom) return
  zoom.set(level)
  state = { level, dir: level >= state.level ? 1 : -1, changes: state.changes + 1 }
  try {
    if (level === 1) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(level))
  } catch {
    // Not kept: it's only for convenience.
  }
  for (const listener of listeners) listener()
}

/** One step in (1) or out (-1). */
export function zoomBy(dir: 1 | -1) {
  state = { ...state, level: bridge()?.get() ?? state.level }
  const at = STEPS.findIndex((step) => step >= state.level - 0.001)
  const next = STEPS[Math.min(STEPS.length - 1, Math.max(0, (at < 0 ? 5 : at) + dir))]!
  zoomTo(next)
}

export const zoomReset = () => zoomTo(1)
export const canZoomIn = (level: number) => level < STEPS[STEPS.length - 1]!
export const canZoomOut = (level: number) => level > STEPS[0]!

export function useZoom(): Zoom {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}

/** The zoom key in a key press: 1 in, -1 out, 0 back to 100%, or null. */
export function zoomKey(e: KeyboardEvent): 1 | -1 | 0 | null {
  const mod = navigator.userAgent.includes('Mac') ? e.metaKey : e.ctrlKey
  if (!mod || e.altKey) return null
  if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') return 1
  if (e.key === '-' || e.code === 'NumpadSubtract') return -1
  if (!e.shiftKey && (e.key === '0' || e.code === 'Numpad0')) return 0
  return null
}

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
