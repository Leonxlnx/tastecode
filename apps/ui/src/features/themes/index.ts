/**
 * Themes for a page to list, choose and edit: the hooks and actions a gallery or an editor needs,
 * and nothing about how they are kept (store.ts) or drawn (@harness/themes, ThemeBackdrop.tsx).
 * docs/THEMES.md says what a theme holds.
 */
import type { Theme, ThemeProblem, ThemeSelection } from '@harness/contracts'
import { builtInThemes, isBuiltInTheme, SYNTAX_THEME } from '@harness/themes'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { onLook, shownLook, type Look } from '../../theme'
import { takesOwn, useBackdrop } from '../backdrop/config'
import { onThemes, slidersOf, themesView, watchThemes } from './store'

export {
  bringThemeBack,
  chooseTheme,
  deleteTheme,
  duplicateTheme,
  resetSliders,
  restoreSelection,
  saveTheme,
  setOwnBackground,
  setSlider,
  takeThemeAway,
  themeColours,
} from './store'
export { isBuiltInTheme, SYNTAX_THEME }

const useView = () => useSyncExternalStore(onThemes, themesView)

/** Every theme, those that come with the app first. Asks for the others the first time. */
export function useThemes(): {
  /** False until they are here. */
  known: boolean
  /** False where nothing keeps them (a plain browser, an older server). */
  available: boolean
  themes: readonly Theme[]
  folder?: string | undefined
} {
  const { state } = useView()
  useEffect(watchThemes, [])
  return {
    known: state.known,
    available: state.available,
    themes: [...builtInThemes(), ...state.list],
    folder: state.folder,
  }
}

/** The theme that was just deleted, for as long as it can come back (`bringThemeBack`). */
export const useLeavingTheme = (): Theme | undefined => useView().leaving

export const useShownLook = (): Look => useSyncExternalStore(onLook, shownLook)

/** The theme a look is drawn with (the look on the page, unless told which). */
export function useCurrentTheme(look?: Look): Theme {
  const { current } = useView()
  const now = useShownLook()
  return current[look ?? now]
}

/** What is chosen and there: the look the app follows, and the theme of each look. */
export const useThemeSelection = (): ThemeSelection => useView().there

/** What is wrong with the chosen theme of a look, with file, key and reason. */
export function useThemeProblems(look?: Look): readonly ThemeProblem[] {
  const { problems } = useView()
  const now = useShownLook()
  return problems[look ?? now]
}

/** The current theme's wallpaper, and whether the person keeps a background of their own over it
    (`own`, which holds under a theme without a wallpaper too). */
export function useThemeWallpaper(look?: Look) {
  const { ownBackground } = useView()
  const now = useShownLook()
  const theme = useCurrentTheme(look)
  const wallpaper = theme.sides[look ?? now]?.wallpaper
  const { source } = useBackdrop()
  const own = takesOwn(ownBackground[look ?? now], source)
  return { theme, wallpaper, own, used: wallpaper !== undefined && !own }
}

/** The values a theme's sliders stand at: the person's, over the theme's own. */
export function useSliderValues(theme: Theme, look: Look): Readonly<Record<string, number>> {
  const read = useCallback(() => JSON.stringify(slidersOf(theme.id)), [theme.id])
  const moved = JSON.parse(useSyncExternalStore(onThemes, read)) as Record<string, number>
  const wallpaper = theme.sides[look]?.wallpaper
  const sliders = wallpaper?.kind === 'program' ? wallpaper.sliders : []
  return Object.fromEntries(
    sliders.map(({ name, min, max, value }) => [
      name,
      Math.min(max, Math.max(min, Object.hasOwn(moved, name) ? moved[name]! : value)),
    ]),
  )
}

/** One theme by its id, as it is now. */
export const useTheme = (id: string): Theme | undefined =>
  useThemes().themes.find((theme) => theme.id === id)
