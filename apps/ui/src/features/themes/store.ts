/**
 * The person's own themes as the window knows them: the list (from the engine, which the server
 * keeps live), which one each look uses, and the sheet that draws it. Outside React; the hooks for
 * a page are in index.ts.
 *
 * A theme is one style sheet with a part per look over the app's own (@harness/themes), so turning
 * from dark to light needs nothing from here, and with the app's own look nothing is on the page.
 * An edit swaps the sheet's text in one step: no reload, no frame in between.
 */
import {
  BUILT_IN_THEME_ID,
  type Theme,
  type ThemeProblem,
  type ThemeSelection,
} from '@harness/contracts'
import {
  builtInTheme,
  hex,
  isBuiltInTheme,
  paintOf,
  parseColour,
  SYNTAX_THEME,
  terminalColours,
  themeCss,
  type ThemePaint,
} from '@harness/themes'
import type { ThemesState } from '@yolren/contracts'
import { host, request } from '../../host'
import {
  crossfade,
  faded,
  onLookChoice,
  repaintLook,
  setThemeChoice,
  shownLook,
  themeChoice,
  type Look,
} from '../../theme'
import {
  chosenTheme,
  isThemeKey,
  keepChosen,
  keepOwnBackground,
  keepSheet,
  keepSliders,
  keepTheme,
  keptTheme,
  LOOKS,
  ownBackground,
  sliderValues,
} from './choice'
import { missingFonts } from './fonts'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const SHEET_ID = 'yl-theme'

/** Everything a page reads, as one value that is replaced whole on every change. */
export type ThemesView = {
  state: ThemesState
  selection: ThemeSelection
  /** The same as far as it is there: a theme whose files are gone leaves the app's own, and is only
      remembered in case they come back. */
  there: ThemeSelection
  /** The theme each look is drawn with; the app's own when nothing else is. */
  current: Record<Look, Theme>
  /** What is wrong with it: its file's faults, and what only this window can find. */
  problems: Record<Look, readonly ThemeProblem[]>
  /** The person keeps a background of their own under it, not the theme's wallpaper. */
  ownBackground: Record<Look, boolean>
}

let state: ThemesState = host.engine
  ? { known: false, available: true, list: [] }
  : { known: true, available: false, list: [] }
let shown: Record<Look, Theme | undefined> = { dark: undefined, light: undefined }
let paints: Record<Look, ThemePaint | undefined> = { dark: undefined, light: undefined }
/** What a wallpaper program's run found, by its theme and version. */
const found = new Map<string, readonly ThemeProblem[]>()
let watching = false
let view: ThemesView | undefined
const listeners = new Set<() => void>()

const runKey = (theme: Theme) => `${theme.id} ${theme.version}`

const selectionNow = (): ThemeSelection => ({
  follow: themeChoice(),
  dark: chosenTheme('dark'),
  light: chosenTheme('light'),
})

/** The theme a look has, or the app's own where the chosen one is known to be gone. */
function thereIs(look: Look): string {
  const id = chosenTheme(look)
  const known = isBuiltInTheme(id) || !state.known || !state.available
  return known || state.list.some((theme) => theme.id === id) ? id : BUILT_IN_THEME_ID
}

/** A theme that comes with the app is part of its code: nothing is asked or kept for it. */
const chosenFiles = () => LOOKS.some((look) => !isBuiltInTheme(chosenTheme(look)))

/** What is wrong with a theme: its file's faults, and what only this window can find. */
export function faultsOf(theme: Theme): readonly ThemeProblem[] {
  if (theme.id === BUILT_IN_THEME_ID) return []
  return [...theme.problems, ...missingFonts(theme), ...(found.get(runKey(theme)) ?? [])]
}

function problemsOf(look: Look): readonly ThemeProblem[] {
  const id = chosenTheme(look)
  // The file as it is now: after a broken edit the look on the page is the one from before it.
  const theme = builtInTheme(id) ?? state.list.find((one) => one.id === id) ?? shown[look]
  return theme ? faultsOf(theme) : []
}

export function themesView(): ThemesView {
  view ??= {
    state,
    selection: selectionNow(),
    there: { follow: themeChoice(), dark: thereIs('dark'), light: thereIs('light') },
    current: { dark: shown.dark ?? SYNTAX_THEME, light: shown.light ?? SYNTAX_THEME },
    problems: { dark: problemsOf('dark'), light: problemsOf('light') },
    ownBackground: {
      dark: ownBackground(thereIs('dark')),
      light: ownBackground(thereIs('light')),
    },
  }
  return view
}

export function onThemes(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function tell() {
  view = undefined
  for (const listener of listeners) listener()
}

/** Asks for the themes, once; from then on every edit comes by itself. */
export function watchThemes() {
  if (watching || !host.engine) return
  watching = true
  host.send({ type: 'themes.watch' })
}

/**
 * The theme a look is drawn with now. A file that cannot be read leaves the one from before it, so
 * a half-written line never throws the app back to another look; a theme that is gone, or that no
 * longer has this look, leaves the app's own.
 */
function resolve(look: Look): Theme | undefined {
  const id = chosenTheme(look)
  if (id === BUILT_IN_THEME_ID) return undefined
  const shipped = builtInTheme(id)
  if (shipped) return shipped.sides[look] ? shipped : undefined
  const before = shown[look]?.id === id ? shown[look] : keptTheme(look)
  if (!state.known || !state.available) return before
  const now = state.list.find((theme) => theme.id === id)
  if (!now) return undefined
  if (now.sides[look]) return now
  return Object.keys(now.sides).length === 0 ? before : undefined
}

const sheetNow = () => document.getElementById(SHEET_ID)

function putSheet(css: string) {
  const sheet = sheetNow()
  if (!css) sheet?.remove()
  else if (sheet) sheet.textContent = css
  else {
    const made = document.createElement('style')
    made.id = SHEET_ID
    made.textContent = css
    document.head.append(made)
  }
}

/** Draws what is chosen, if that is not what is on the page already, and keeps it for a start. */
function apply() {
  const next = { dark: resolve('dark'), light: resolve('light') }
  const changed = LOOKS.some(
    (look) => next[look]?.version !== shown[look]?.version || next[look]?.id !== shown[look]?.id,
  )
  shown = next
  paints = {
    dark: next.dark && paintOf(next.dark, 'dark'),
    light: next.light && paintOf(next.light, 'light'),
  }
  const css = themeCss([paints.dark, paints.light])
  if (changed || css !== (sheetNow()?.textContent ?? '')) repaintLook(() => putSheet(css))
  keep(css)
  tell()
}

/** What the next window opens with. */
function keep(css: string) {
  for (const look of LOOKS) {
    const theme = shown[look]
    if (isBuiltInTheme(chosenTheme(look))) keepTheme(look, undefined)
    // Known to be gone: this computer forgets it. Until the server has said so, it stays.
    else if (theme || (state.known && state.available)) keepTheme(look, theme)
  }
  keepSheet(css)
  window.yolren?.grounds?.({
    ...(paints.dark ? { dark: hexOf(paints.dark.colours.sidebar) } : {}),
    ...(paints.light ? { light: hexOf(paints.light.colours.sidebar) } : {}),
  })
}

const hexOf = (colour: string) => hex({ ...parseColour(colour)!, a: 1 })

/** Before the page is drawn for the first time (main.tsx), after the look is set. */
export function startThemes() {
  // Nobody themed anything: nothing is read, asked or drawn.
  if (sheetNow() || LOOKS.some((look) => chosenTheme(look) !== BUILT_IN_THEME_ID)) apply()
  if (chosenFiles()) watchThemes()
  if (host.engine)
    host.on((message) => {
      if (message.type !== 'themes.state') return
      state = message.themes
      if (chosenFiles()) apply()
      else tell()
    })
  onLookChoice(tell)
  addEventListener('storage', (e) => {
    if (!isThemeKey(e.key)) return
    // Another window chose: what it kept is right for this one too.
    if (chosenFiles()) watchThemes()
    apply()
  })
}

// ── what is drawn, for what CSS does not reach ──

/** Names what is on the page: the look, and the theme's version. For what is drawn once and kept. */
export function paintKey(): Look | `${Look} ${string}` {
  const look = shownLook()
  const theme = shown[look]
  return theme ? `${look} ${runKey(theme)}` : look
}

/** The terminal's colours and font under a theme; nothing with the app's own look. */
export function terminalPaint(look: Look) {
  const paint = paints[look]
  return paint && { theme: terminalColours(paint.colours), font: paint.fonts.code }
}

/** The colours a look is drawn with, worked out; nothing with the app's own look. */
export const themeColours = (look: Look) => paints[look]?.colours

// ── choosing ──

/** Waits for the list, however long the server takes over it; asks for it when nobody has. */
export function themesKnown(): Promise<void> {
  watchThemes()
  return new Promise((done) => {
    if (state.known) return done()
    const stop = onThemes(() => {
      if (!state.known) return
      stop()
      done()
    })
  })
}

/** The list with what is chosen in it, asked for when it is not here yet. */
async function listed(within = 8_000): Promise<Theme[]> {
  if (!state.known)
    await Promise.race([themesKnown(), new Promise((late) => setTimeout(late, within))])
  return state.list
}

export async function themeById(id: string): Promise<Theme | undefined> {
  return builtInTheme(id) ?? (await listed()).find((theme) => theme.id === id)
}

/**
 * Use a theme for one look, or for every look it has.
 * `show`: when the look on the page is none of them, the app turns to one that is.
 * `smooth`: the window turns to it in one movement instead of one step, from the point `from`.
 */
export async function chooseTheme(
  id: string,
  options: {
    look?: Look | undefined
    show?: boolean
    smooth?: boolean
    from?: { x: number; y: number } | undefined
  } = {},
): Promise<ThemeSelection> {
  const theme = await themeById(id)
  if (!theme) throw new Error('There is no such theme.')
  const looks = LOOKS.filter(
    (look) => theme.sides[look] && (options.look === undefined || look === options.look),
  )
  if (looks.length === 0) throw new Error('The theme has no such look.')
  const put = () => {
    for (const look of looks) keepChosen(look, id)
    apply()
    if (options.show && !looks.includes(shownLook())) setThemeChoice(looks[0]!)
  }
  if (options.smooth) await crossfade(put, options.from)
  else {
    await faded()
    put()
  }
  return selectionNow()
}

/** Everything chosen at once: what Undo puts back. */
export async function restoreSelection(selection: ThemeSelection): Promise<void> {
  if (LOOKS.some((look) => !isBuiltInTheme(selection[look]))) await listed()
  await faded()
  for (const look of LOOKS) keepChosen(look, selection[look])
  apply()
  setThemeChoice(selection.follow)
}

/** Under the theme on the page: the person's own background, or the wallpaper it brings. */
export function setOwnBackground(on: boolean) {
  keepOwnBackground(thereIs(shownLook()), on)
  tell()
}

// ── the wallpaper's sliders ──

export const slidersOf = sliderValues

/** Puts all of a theme's sliders back where the theme has them. */
export function resetSliders(theme: string) {
  keepSliders(theme, undefined)
  tell()
}

/** Moves a slider; `undefined` puts the theme's own value back. */
export function setSlider(theme: string, name: string, value: number | undefined) {
  const { [name]: _before, ...rest } = sliderValues(theme)
  keepSliders(theme, value === undefined ? rest : { ...rest, [name]: value })
  tell()
}

// ── the files ──

async function ask(make: Parameters<typeof request<'themes.done'>>[0]) {
  if (!host.engine) throw new Error('Themes are kept by the desktop app.')
  watchThemes()
  const done = await request(make, 'themes.done')
  if (done.error !== undefined) throw new Error(done.error)
  return done
}
export async function themePicture(theme: string, name: string): Promise<Blob> {
  const { picture } = await ask((id) => ({ type: 'themes.picture', id, theme, name }))
  if (!picture) throw new Error('The theme has no such picture.')
  const bytes = Uint8Array.from(atob(picture.data), (char) => char.charCodeAt(0))
  return new Blob([bytes], { type: picture.mimeType })
}

/** What a wallpaper's run in this window found; empty when it runs. */
export function wallpaperFound(theme: Theme, problems: readonly ThemeProblem[]) {
  const key = runKey(theme)
  // Told only when it is news: a page that hears of it draws again, and would find the same.
  if (JSON.stringify(found.get(key) ?? []) === JSON.stringify(problems)) return
  found.delete(key)
  found.set(key, problems)
  // Every edit is a version of its own; the last few are all anybody asks for.
  if (found.size > 20) found.delete(found.keys().next().value!)
  tell()
}
