/**
 * What an editor changes in a theme's file, as plain steps from one file to the next: a colour of
 * one look, a font, the wallpaper, a second look. Everything a person or an agent wrote beside it
 * stays as it stands. docs/THEMES.md says what the file holds.
 */
import type { ThemeSide } from '@harness/contracts'
import {
  builtInThemes,
  fromLch,
  hex,
  isColourName,
  kindOf,
  parseColour,
  toLch,
  type ColourName,
} from '@harness/themes'
import type { Look } from '../../theme'

/** A theme's file as it is read, whatever else somebody wrote in it. */
export type ThemeFile = Readonly<Record<string, unknown>>
export type Seed = 'base' | 'text' | 'accent'
/** What a look holds; with both looks each has a block of its own, with one it stands at the top. */
const OF_A_LOOK = ['base', 'text', 'accent', 'colors', 'wallpaper'] as const

export const isRow = (value: unknown): value is ThemeFile =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A theme's text as a file to edit; nothing when it cannot be read. */
export function fileOf(source: string): ThemeFile | undefined {
  try {
    const file: unknown = JSON.parse(source)
    return isRow(file) ? file : undefined
  } catch {
    return undefined
  }
}

function put(row: ThemeFile, key: string, value: unknown): ThemeFile {
  if (value !== undefined) return { ...row, [key]: value }
  const { [key]: _gone, ...rest } = row
  return rest
}

export function withValue(file: ThemeFile, look: Look, key: string, value: unknown): ThemeFile {
  const block = file[look]
  return isRow(block) ? { ...file, [look]: put(block, key, value) } : put(file, key, value)
}

/** What a look takes for a key: its own block's value, else the one at the top. */
export const valueOf = (file: ThemeFile, look: Look, key: string): unknown => {
  const block = file[look]
  return (isRow(block) ? block[key] : undefined) ?? file[key]
}

export const withCorners = (file: ThemeFile, corners: number) =>
  put(file, 'corners', corners === 1 ? undefined : corners)

export const withGrain = (file: ThemeFile, grain: number) =>
  put(file, 'grain', grain === 1 ? undefined : grain)

export function withFont(file: ThemeFile, kind: 'interface' | 'code', name: string | undefined) {
  const fonts = put(isRow(file['fonts']) ? file['fonts'] : {}, kind, name)
  return put(file, 'fonts', Object.keys(fonts).length > 0 ? fonts : undefined)
}

/** The wallpaper a file has for a look, or for the other one when it only has that. */
export function wallpaperIn(file: ThemeFile, look: Look): ThemeFile | undefined {
  const found = [look, 'dark' as const, 'light' as const]
    .map((one) => valueOf(file, one, 'wallpaper'))
    .find(isRow)
  return found
}

/** A colour of a look by its name, or without one the colour the theme works out for it. */
export function withColour(
  file: ThemeFile,
  look: Look,
  name: ColourName,
  colour: string | undefined,
): ThemeFile {
  const had = valueOf(file, look, 'colors')
  const colours = put(isRow(had) ? had : {}, name, colour)
  return withValue(file, look, 'colors', Object.keys(colours).length > 0 ? colours : undefined)
}

/** What takes some of the accent. */
const ACCENTED: readonly string[] = [
  'selected',
  'bubble',
  'tray',
  'attention',
  'focus',
  // New chat's bands walk on from it.
  'band-1',
  'band-2',
  'band-3',
  'band-4',
  'band-5',
  'band-light',
]

/**
 * A copy of a theme brings that theme's own sidebar, cards and bubble along, made for its page and
 * accent. Under another page they are the wrong ones, so they are worked out anew; a colour the
 * person chose is theirs and stays.
 */
function withoutBrought(file: ThemeFile, look: Look, seed: Seed): ThemeFile {
  const had = valueOf(file, look, 'colors')
  if (seed === 'text' || !isRow(had)) return file
  const brought = (name: string, value: unknown) =>
    (seed === 'accent'
      ? ACCENTED.includes(name)
      : isColourName(name) && kindOf(name) === 'surface') &&
    builtInThemes().some((theme) => theme.sides[look]?.colours[name] === value)
  const rest = Object.entries(had).filter(([name, value]) => !brought(name, value))
  if (rest.length === Object.keys(had).length) return file
  return withValue(file, look, 'colors', rest.length > 0 ? Object.fromEntries(rest) : undefined)
}

/** A colour of a look. A plain ground behind the page is the page's own colour and goes with it. */
export function withSeed(file: ThemeFile, look: Look, seed: Seed, colour: string): ThemeFile {
  const next = withValue(withoutBrought(file, look, seed), look, seed, colour)
  const wallpaper = valueOf(file, look, 'wallpaper')
  const plain = isRow(wallpaper) && !wallpaper['program'] && !wallpaper['picture']
  return seed === 'base' && plain ? withValue(next, look, 'wallpaper', { color: colour }) : next
}

/** Another wallpaper behind every look the theme has. */
export function withWallpaper(
  file: ThemeFile,
  looks: readonly Look[],
  make: (look: Look) => ThemeFile | undefined,
): ThemeFile {
  // One at the top is under both looks; it goes, or taking it from a block would bring it back.
  let next = put(file, 'wallpaper', undefined)
  for (const look of looks) next = withValue(next, look, 'wallpaper', make(look))
  return next
}

/** All the colours of a look at once: those of a theme, or three found in a picture. */
export function withColours(
  file: ThemeFile,
  look: Look,
  { base, text, accent, colours }: Pick<ThemeSide, 'base' | 'text' | 'accent' | 'colours'>,
): ThemeFile {
  const all = { base, text, accent, colors: Object.keys(colours).length > 0 ? colours : undefined }
  return Object.entries(all).reduce((next, [key, value]) => withValue(next, look, key, value), file)
}

/** Another value in the wallpaper of one look: its shade, whether it leads on New chat, or where a
    slider stands. */
export function withWallpaperValue(
  file: ThemeFile,
  look: Look,
  change: { shade: number } | { leads: boolean } | { slider: string; value: number },
): ThemeFile {
  const wallpaper = valueOf(file, look, 'wallpaper')
  if (!isRow(wallpaper)) return file
  if ('shade' in change)
    return withValue(file, look, 'wallpaper', { ...wallpaper, shade: change.shade })
  if ('leads' in change)
    return withValue(
      file,
      look,
      'wallpaper',
      put(wallpaper, 'leads', change.leads ? undefined : false),
    )
  const sliders = isRow(wallpaper['sliders']) ? wallpaper['sliders'] : {}
  const slider = sliders[change.slider]
  if (!isRow(slider)) return file
  return withValue(file, look, 'wallpaper', {
    ...wallpaper,
    sliders: { ...sliders, [change.slider]: { ...slider, value: change.value } },
  })
}

/** Where a look made from the other one starts: the same hues, day for night. */
function turned(colour: string, to: { l: (l: number) => number; c: (c: number) => number }) {
  const { l, c, h } = toLch(parseColour(colour)!)
  return hex(fromLch({ l: to.l(l), c: to.c(c), h }))
}
const START = {
  light: {
    base: { l: () => 0.983, c: (c: number) => Math.min(c, 0.01) },
    text: { l: () => 0.26, c: (c: number) => Math.min(c * 1.5, 0.03) },
    accent: { l: (l: number) => Math.min(l, 0.52), c: (c: number) => c },
  },
  dark: {
    base: { l: () => 0.19, c: (c: number) => Math.min(c * 1.5, 0.025) },
    text: { l: () => 0.92, c: (c: number) => Math.min(c, 0.02) },
    accent: { l: (l: number) => Math.max(l, 0.76), c: (c: number) => c },
  },
} as const

/** Gives a theme with one look the other, made from the first. */
export function withBothLooks(file: ThemeFile, have: Look, side: ThemeSide): ThemeFile {
  const other = have === 'dark' ? 'light' : 'dark'
  const start = START[other]
  let top: ThemeFile = file
  let first: ThemeFile = isRow(file[have]) ? file[have] : {}
  for (const key of OF_A_LOOK) {
    if (first[key] === undefined && file[key] !== undefined) first = { ...first, [key]: file[key] }
    top = put(top, key, undefined)
  }
  const wallpaper = first['wallpaper']
  return {
    ...top,
    look: 'both',
    [have]: first,
    [other]: {
      base: turned(side.base, start.base),
      text: turned(side.text, start.text),
      accent: turned(side.accent, start.accent),
      // Its still colour is the first look's own; without one it is the page's.
      ...(isRow(wallpaper) ? { wallpaper: put(wallpaper, 'still', undefined) } : {}),
    },
  }
}
