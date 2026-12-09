/**
 * The window's theme: light, dark, or the system's. One value, kept in `yolren.theme` with the
 * window's other choices (zoom, wrap), light when nothing is kept, so a window nobody chose
 * for looks exactly as the designer drew it.
 *
 * `public/theme-boot.js` (a blocking script in index.html's head) puts a kept dark theme on
 * `<html>` before the first paint; `startTheme()` (main.tsx, before anything is drawn) takes
 * over from there: it applies the same value as `data-theme` and `color-scheme`, follows the
 * system while the choice is `system`, follows the other windows (the side chat) when one of
 * them changes it, and tells the desktop shell, which colours the window behind the page and
 * sets the native theme (menus, dialogs, web pages in the Browser panel) to match.
 *
 * The colours themselves live in CSS under `:root[data-theme='dark']`; the surfaces that are
 * drawn from script (terminal, editor) follow through `onThemeChange` (surfaces.ts).
 */
import { useSyncExternalStore } from 'react'
import { shellBridge } from '../../shell'

export type ThemePreference = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

/** Also read by public/theme-boot.js: keep the two in step. */
export const THEME_KEY = 'yolren.theme'
export const DARK_QUERY = '(prefers-color-scheme: dark)'
export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system']

const isPreference = (value: unknown): value is ThemePreference =>
  value === 'light' || value === 'dark' || value === 'system'

/** The kept choice; light when there is none, it's unreadable or it isn't one of the three. */
export function readThemePreference(storage: Pick<Storage, 'getItem'> | undefined = local()) {
  try {
    const kept = storage?.getItem(THEME_KEY)
    return isPreference(kept) ? kept : 'light'
  } catch {
    return 'light'
  }
}

/** The theme a choice comes to, given whether the system is dark now. */
export function resolveTheme(preference: ThemePreference, systemDark: boolean): Theme {
  if (preference === 'system') return systemDark ? 'dark' : 'light'
  return preference
}

/** The dark layer (public/theme-dark.css, generated from the light CSS): in the page only
    while it's dark, so light carries none of it. theme-boot.js adds the same element. */
export const DARK_SHEET_ID = 'yl-theme-dark'
const DARK_SHEET_HREF = 'theme-dark.css'

/** Puts a theme on the document: `data-theme` (what the CSS keys on), `color-scheme` (form
    controls, default scrollbars) and the dark layer. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement) {
  if (root.dataset['theme'] !== theme) root.dataset['theme'] = theme
  if (root.style.colorScheme !== theme) root.style.colorScheme = theme
  const doc = root.ownerDocument
  const sheet = doc.getElementById(DARK_SHEET_ID)
  if (theme === 'dark' && !sheet) {
    const link = doc.createElement('link')
    link.id = DARK_SHEET_ID
    link.rel = 'stylesheet'
    link.href = DARK_SHEET_HREF
    doc.head.append(link)
  } else if (theme === 'light') sheet?.remove()
}

/** What the shell is told: the choice, what it comes to, and the colour the window's frame
    is painted (`#rrggbb`), for the window behind the page now and at the next launch. */
export type ThemeReport = { preference: ThemePreference; theme: Theme; background: string }

/** `rgb(r, g, b)` (what getComputedStyle gives) as `#rrggbb`; undefined for anything else,
    a see-through colour included. */
export function hexOfRgb(value: string): string | undefined {
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value)
  if (!m) return undefined
  if (m[4] !== undefined && m[4] !== '1' && m[4] !== '100%') return undefined
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
}

type State = { preference: ThemePreference; theme: Theme }
let state: State = { preference: 'light', theme: 'light' }
const listeners = new Set<() => void>()
let started = false
let reporting = 0

function local(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

function systemDark(): boolean {
  return globalThis.matchMedia?.(DARK_QUERY).matches ?? false
}

function set(preference: ThemePreference) {
  const theme = resolveTheme(preference, systemDark())
  const changed = preference !== state.preference || theme !== state.theme
  state = { preference, theme }
  applyTheme(theme)
  report()
  if (changed) for (const listener of listeners) listener()
}

/** Tells the shell once the frame is painted in the theme (the next frame; the frame is the
    `.nd` element, which appears with the app's first render). */
function report(tries = 0) {
  const bridge = shellBridge()
  if (!bridge?.setUiTheme || typeof requestAnimationFrame !== 'function') return
  cancelAnimationFrame(reporting)
  reporting = requestAnimationFrame(() => {
    const frame = document.querySelector<HTMLElement>('.nd')
    if (!frame) {
      if (tries < 120) report(tries + 1)
      return
    }
    const background = hexOfRgb(getComputedStyle(frame).backgroundColor)
    if (!background) return
    void bridge.setUiTheme?.({ ...state, background }).catch(() => {})
  })
}

/** Applies the kept theme and follows the system and the other windows from then on. Call
    once, before the first render. */
export function startTheme() {
  if (started) return
  started = true
  set(readThemePreference())
  globalThis.matchMedia?.(DARK_QUERY).addEventListener('change', () => {
    if (state.preference === 'system') set('system')
  })
  // Another window of the app (the side chat) changed it.
  globalThis.addEventListener?.('storage', (e) => {
    if (e.key === THEME_KEY || e.key === null) set(readThemePreference())
  })
}

/** Chooses the theme: kept, applied, and told to the shell. */
export function setThemePreference(preference: ThemePreference) {
  try {
    local()?.setItem(THEME_KEY, preference)
  } catch {
    // Not kept: it still applies to this window until it closes.
  }
  set(preference)
}

/** The theme the window is in now. */
export const currentTheme = (): Theme => state.theme

/** Calls `listener` whenever the theme or the choice changes; returns how to stop. */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The choice and what it comes to, for a component. */
export function useTheme(): State {
  return useSyncExternalStore(onThemeChange, () => state)
}

/** For tests: forget the started state. */
export function resetThemeForTests() {
  started = false
  state = { preference: 'light', theme: 'light' }
  listeners.clear()
}

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
