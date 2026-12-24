import { useSyncExternalStore } from 'react'
import { pressThrough } from './pressThrough'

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
/** A look asked for only while a theme is edited (features/themes/editor.ts); nothing keeps it. */
let held: Look | undefined

const wanted = (): Look => held ?? (choice === 'system' ? (systemDark ? 'dark' : 'light') : choice)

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

/** Repaints that follow each other within this time are one, a colour being dragged for example. */
const REPAINTS_MS = 400
let repainted = -Infinity

/**
 * What the looks are drawn with changed (features/themes: a theme chosen, or its file edited).
 * Swapped in one step like a look, without anything fading, and told to whoever draws by hand.
 * Every turn of the mark on the page costs as much as the swap itself, so it stays for all of a drag.
 */
export function repaintLook(swap: () => void) {
  const root = document.documentElement
  const now = performance.now()
  const goesOn = now - repainted < REPAINTS_MS
  repainted = now
  root.dataset['themeSwap'] = ''
  swap()
  for (const listener of lookListeners) listener(shownLook())
  const done = () => {
    if (repainted === now) delete root.dataset['themeSwap']
  }
  requestAnimationFrame(() =>
    requestAnimationFrame(goesOn ? () => setTimeout(done, REPAINTS_MS) : done),
  )
}

/** A change of the whole window is being shown; `changed` is when the page itself has turned. */
let fading: { changed: Promise<void> } | undefined

/** Until a change that was handed over is made: what follows it may not be made before it. */
export const faded = (): Promise<void> | undefined => fading?.changed

/**
 * One change of the whole window, another theme for one, in one movement: it opens from where the
 * person pressed (`from`, in the window), or fades over shortly (`data-turn` in desktop.css). At once
 * without motion. The page is changed only at the next frame, so one that comes meanwhile waits for
 * it: two quick choices end on the second.
 */
export async function crossfade(
  change: () => void,
  from?: { x: number; y: number },
): Promise<void> {
  if (fading) {
    await fading.changed
    return change()
  }
  if (still.matches || document.hidden || !document.startViewTransition) return change()
  const root = document.documentElement
  root.dataset['turn'] = from ? 'open' : 'fade'
  if (from) {
    root.style.setProperty('--turn-x', `${Math.round(from.x)}px`)
    root.style.setProperty('--turn-y', `${Math.round(from.y)}px`)
  }
  const transition = document.startViewTransition(change)
  transition.ready.catch(() => {})
  pressThrough(transition)
  const mine = { changed: transition.updateCallbackDone.catch(() => {}) }
  fading = mine
  const done = () => {
    if (fading !== mine) return
    fading = undefined
    delete root.dataset['turn']
    root.style.removeProperty('--turn-x')
    root.style.removeProperty('--turn-y')
  }
  void transition.finished.then(done, done)
  await transition.updateCallbackDone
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
  if (smooth && !fading && !still.matches && document.startViewTransition) {
    const transition = document.startViewTransition(swap)
    // A transition the browser skips (a second switch while one runs, a window that isn't
    // drawn) still swaps the look, but rejects `ready` with an AbortError: nothing to do then.
    transition.ready.catch(() => {})
    pressThrough(transition)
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

/** The choice as a switch marks it: while a look is held, the one that is on the page. */
export const useThemeChoice = () => useSyncExternalStore(onLookChoice, () => held ?? choice)

export const themeChoice = (): ThemeChoice => choice

/** Shows a look for as long as it is held, whatever is chosen; `undefined` lets go of it. */
export function holdLook(look: Look | undefined) {
  if (held === look) return
  held = look
  for (const listener of choiceListeners) listener()
  paint(true)
}

export function setThemeChoice(next: ThemeChoice) {
  if (next === choice) return holdLook(undefined)
  held = undefined
  choice = next
  localStorage.setItem(KEY, next)
  for (const listener of choiceListeners) listener()
  settle(true)
}

export function toggleLook() {
  setThemeChoice(shownLook() === 'dark' ? 'light' : 'dark')
}
