/**
 * Which theme each look uses, and what this computer keeps of it so the next window opens in its
 * colours at once: the theme as it was last right, and the sheet made from it, which
 * public/theme-start.js puts on the page before anything is drawn.
 *
 * `syntax` is the app's own look: nothing is kept for it and no sheet is on the page.
 */
import { BUILT_IN_THEME_ID, ThemeIdSchema, ThemeSchema, type Theme } from '@harness/contracts'
import type { Look } from '../../theme'

export const LOOKS = ['dark', 'light'] as const satisfies readonly Look[]
export const SHEET_KEY = 'yolren.theme.sheet'
const choiceKey = (look: Look) => `yolren.theme.${look}`
const keptKey = (look: Look) => `yolren.theme.${look}.kept`

/** Whether another window's change of `key` is one of a theme's. */
export const isThemeKey = (key: string | null) =>
  key === null || (key.startsWith('yolren.theme.') && key !== SHEET_KEY)

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
/** Writes only what is new: a write tells every other window, which writes in turn. */
const write = (key: string, value: string | null) => {
  try {
    if (localStorage.getItem(key) === value) return
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Full or not there: it holds for this session.
  }
}
const parsed = (key: string): unknown => {
  try {
    return JSON.parse(read(key) ?? 'null')
  } catch {
    return null
  }
}

export function chosenTheme(look: Look): string {
  const id = ThemeIdSchema.safeParse(read(choiceKey(look)))
  return id.success ? id.data : BUILT_IN_THEME_ID
}
export const keepChosen = (look: Look, id: string) =>
  write(choiceKey(look), id === BUILT_IN_THEME_ID ? null : id)

/** The theme as it was last right for this look, for a start without the server and a broken edit. */
export function keptTheme(look: Look): Theme | undefined {
  const theme = ThemeSchema.safeParse(parsed(keptKey(look)))
  return theme.success && theme.data.id === chosenTheme(look) && theme.data.sides[look]
    ? theme.data
    : undefined
}
/** Kept without its file's text, which only an editor needs. */
export const keepTheme = (look: Look, theme: Theme | undefined) =>
  write(keptKey(look), theme ? JSON.stringify({ ...theme, source: '' }) : null)

export const keepSheet = (css: string) => write(SHEET_KEY, css || null)
