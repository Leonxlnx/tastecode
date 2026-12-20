import { useSyncExternalStore } from 'react'

const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const KEY = 'yolren.zoom'

export type Zoom = { level: number; dir: 1 | -1; changes: number }

let state: Zoom = { level: 1, dir: 1, changes: 0 }
const listeners = new Set<() => void>()

const bridge = () => window.yolren?.zoom

export const canZoom = () => !!bridge()

/** The zoom a desktop window opens at while nothing is kept: 100 %, the owner's call of 20 Dec
    (a fresh install opened at the raised 110 % of August). A level the user chose stays kept. */
export const DEFAULT_ZOOM = 1

/**
 * Puts back the zoom the user chose, 100 % included, or the default when none is kept. The
 * desktop shell leaves the level to the page.
 */
export function startZoom() {
  const zoom = bridge()
  if (!zoom) return
  let kept = DEFAULT_ZOOM
  try {
    kept = Number(localStorage.getItem(KEY) ?? DEFAULT_ZOOM)
  } catch {}
  if (!STEPS.includes(kept)) kept = DEFAULT_ZOOM
  state = { ...state, level: kept }
  zoom.set(kept)
}

function zoomTo(level: number) {
  const zoom = bridge()
  if (!zoom) return
  zoom.set(level)
  state = { level, dir: level >= state.level ? 1 : -1, changes: state.changes + 1 }
  try {
    localStorage.setItem(KEY, String(level))
  } catch {}
  for (const listener of listeners) listener()
}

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

export function zoomKey(e: KeyboardEvent): 1 | -1 | 0 | null {
  const mod = navigator.userAgent.includes('Mac') ? e.metaKey : e.ctrlKey
  if (!mod || e.altKey) return null
  if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') return 1
  if (e.key === '-' || e.code === 'NumpadSubtract') return -1
  if (!e.shiftKey && (e.key === '0' || e.code === 'Numpad0')) return 0
  return null
}

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
