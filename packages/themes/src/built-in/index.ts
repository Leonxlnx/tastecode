/**
 * The themes that ship with the app. Each is written as anybody would write one (docs/THEMES.md)
 * and read by the same reader, so a copy of it is a file like any other. They are part of the
 * code, not of the person's folder: nothing there can change them, and an update brings them along.
 */
import { BUILT_IN_THEME_ID, type Theme } from '@harness/contracts'
import { namedFiles, readTheme } from '../schema.js'
import { SYNTAX_THEME } from '../syntax.js'
import { CONTRAST } from './contrast.js'
import { DAHLIA } from './dahlia.js'
import { DAYBREAK } from './daybreak.js'
import { PAPER } from './paper.js'
import { PINES } from './pines.js'
import { PIXEL } from './pixel.js'
import { SIGNAL } from './signal.js'
import type { BuiltInSource } from './source.js'

/** By id, in the order they are shown after the app's own. */
const SOURCES = new Map<string, BuiltInSource>([
  ['signal', SIGNAL],
  ['paper', PAPER],
  ['pines', PINES],
  ['pixel', PIXEL],
  ['daybreak', DAYBREAK],
  ['dahlia', DAHLIA],
  ['high-contrast', CONTRAST],
])

/** Their ids; no theme of the person's own takes one. */
export const BUILT_IN_THEME_IDS: readonly string[] = [BUILT_IN_THEME_ID, ...SOURCES.keys()]
export const isBuiltInTheme = (id: string) => BUILT_IN_THEME_IDS.includes(id)

/** Changes with what the theme is, so a window that kept the one before an update draws the new. */
function versionOf(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1)
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return `built-in-${hash.toString(16)}`
}

const read = new Map<string, Theme>([[BUILT_IN_THEME_ID, SYNTAX_THEME]])

/** One of them, read the first time it is asked for: an app nobody themes reads none. */
export function builtInTheme(id: string): Theme | undefined {
  const known = read.get(id)
  if (known) return known
  const own = SOURCES.get(id)
  if (!own) return undefined
  const source = `${JSON.stringify(own.source, null, 2)}\n`
  const [name] = namedFiles(source).programs
  const theme = readTheme(
    { id, file: 'theme.json', source, programs: name ? { [name]: own.program } : {} },
    versionOf(source + own.program),
  )
  read.set(id, theme)
  return theme
}

export const builtInThemes = (): Theme[] => BUILT_IN_THEME_IDS.map((id) => builtInTheme(id)!)
