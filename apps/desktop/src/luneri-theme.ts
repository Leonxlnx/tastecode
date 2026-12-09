import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LUNERI_BACKGROUND } from './luneri-window.js'

/**
 * The designer's interface's theme, as the shell keeps it (apps/ui
 * src/features/theme/theme.ts owns it; the page reports it here). The shell uses it for what
 * the page cannot paint: the native theme (menus, dialogs, the pages in the Browser panel's
 * webviews, macOS window appearance) and the window's own colour behind the page, before the
 * first frame and while a window opens. Nothing kept means light, exactly as before.
 *
 * Kept in its own file, not the classic interface's window-chrome.json: a 0.5.1 user's
 * window-chrome.json can say dark, and a dark first frame before a light page would be a flash.
 */
export type UiThemePreference = 'light' | 'dark' | 'system'
export type UiTheme = 'light' | 'dark'

/** What the page reports after every change. */
export type UiThemeReport = { preference: UiThemePreference; theme: UiTheme; background: string }

/** What is kept: the choice and the frame colour last painted in each theme. */
export type KeptUiTheme = {
  preference: UiThemePreference
  backgrounds: Partial<Record<UiTheme, string>>
}

const isPreference = (value: unknown): value is UiThemePreference =>
  value === 'light' || value === 'dark' || value === 'system'
const isTheme = (value: unknown): value is UiTheme => value === 'light' || value === 'dark'
const isOpaqueHex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

export function parseUiThemeReport(value: unknown): UiThemeReport {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid theme report')
  const { preference, theme, background } = value as Record<string, unknown>
  if (!isPreference(preference) || !isTheme(theme) || !isOpaqueHex(background)) {
    throw new Error('Invalid theme report')
  }
  return { preference, theme, background: background.toLowerCase() }
}

/** The kept state with a report folded in. */
export function withReport(kept: KeptUiTheme | undefined, report: UiThemeReport): KeptUiTheme {
  return {
    preference: report.preference,
    backgrounds: { ...kept?.backgrounds, [report.theme]: report.background },
  }
}

/** `nativeTheme.themeSource` for a choice; light when nothing is kept. */
export function uiThemeSource(kept: KeptUiTheme | undefined): UiThemePreference {
  return kept?.preference ?? 'light'
}

/**
 * The window's colour before the page paints, for the theme the window opens in. A theme no
 * frame colour was kept for yet (never painted in it) gets the light frame colour, as before.
 */
export function uiWindowBackground(kept: KeptUiTheme | undefined, systemDark: boolean): string {
  const preference = uiThemeSource(kept)
  const theme: UiTheme = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference
  return kept?.backgrounds[theme] ?? LUNERI_BACKGROUND
}

export function loadUiTheme(filePath: string): KeptUiTheme | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    if (typeof value !== 'object' || value === null) return undefined
    const { preference, backgrounds } = value as Record<string, unknown>
    if (!isPreference(preference)) return undefined
    const kept: KeptUiTheme = { preference, backgrounds: {} }
    if (typeof backgrounds === 'object' && backgrounds !== null) {
      for (const theme of ['light', 'dark'] as const) {
        const colour = (backgrounds as Record<string, unknown>)[theme]
        if (isOpaqueHex(colour)) kept.backgrounds[theme] = colour.toLowerCase()
      }
    }
    return kept
  } catch {
    return undefined
  }
}

export function saveUiTheme(filePath: string, kept: KeptUiTheme): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, `${JSON.stringify(kept)}\n`, { encoding: 'utf8', mode: 0o600 })
}
