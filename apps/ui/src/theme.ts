import { useSyncExternalStore } from 'react'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type ThemeChoice = 'system' | 'light' | 'dark'
export type Look = 'light' | 'dark'

const KEY = 'yolren.theme'
const media = matchMedia('(prefers-color-scheme: dark)')
const still = matchMedia('(prefers-reduced-motion: reduce)')
const choiceListeners = new Set<() => void>()
const lookListeners = new Set<(look: Look) => void>()

const read = (): ThemeChoice => {
  const saved = localStorage.getItem(KEY)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

let choice = read()
let systemDark = media.matches

const wanted = (): Look => (choice === 'system' ? (systemDark ? 'dark' : 'light') : choice)

export const shownLook = (): Look =>
  document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light'

export function onLook(listener: (look: Look) => void) {
  lookListeners.add(listener)
  return () => void lookListeners.delete(listener)
}

/** Calls `listener` when the choice of look changes, here or in another window. */
export function onLookChoice(listener: () => void) {
  choiceListeners.add(listener)
  return () => void choiceListeners.delete(listener)
}

/**
 * What the looks are drawn with changed (features/themes: a theme chosen, or its file edited).
 * Swapped in one step like a look, without anything fading, and told to whoever draws by hand.
 */
export function repaintLook(swap: () => void) {
  const root = document.documentElement
  root.dataset['themeSwap'] = ''
  swap()
  for (const listener of lookListeners) listener(shownLook())
  requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset['themeSwap']))
}

function paint(smooth: boolean) {
  const root = document.documentElement
  const next = wanted()
  if (root.dataset['theme'] === next) return
  const swap = () => {
    root.dataset['theme'] = next
    for (const listener of lookListeners) listener(next)
  }
  root.dataset['themeSwap'] = ''
  const done = () => delete root.dataset['themeSwap']
  if (smooth && !still.matches && document.startViewTransition) {
    const transition = document.startViewTransition(swap)
    // A transition the browser skips (a second switch while one runs, a window that isn't
    // drawn) still swaps the look, but rejects `ready` with an AbortError: nothing to do then.
    transition.ready.catch(() => {})
    void transition.finished.then(done, done)
    return
  }
  swap()
  requestAnimationFrame(() => requestAnimationFrame(done))
}

function settle(smooth: boolean) {
  const bridge = window.yolren
  if (!bridge) return paint(smooth)
  if (choice !== 'system') paint(smooth)
  const asked = choice
  void bridge.theme(asked).then((dark) => {
    if (asked !== choice || choice !== 'system') return
    systemDark = dark
    paint(smooth)
  })
}

export function startTheme() {
  paint(false)
  settle(false)
  media.addEventListener('change', () => {
    if (choice !== 'system') return
    systemDark = media.matches
    paint(true)
  })
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    choice = read()
    for (const listener of choiceListeners) listener()
    settle(true)
  })
}

export const useThemeChoice = () => useSyncExternalStore(onLookChoice, () => choice)

export const themeChoice = (): ThemeChoice => choice

export function setThemeChoice(next: ThemeChoice) {
  if (next === choice) return
  choice = next
  localStorage.setItem(KEY, next)
  for (const listener of choiceListeners) listener()
  settle(true)
}

export function toggleLook() {
  setThemeChoice(shownLook() === 'dark' ? 'light' : 'dark')
}
