/**
 * Themes for a page to list and choose: hooks and actions for Settings,
 * and nothing about how they are kept (store.ts) or drawn (@harness/themes).
 * docs/THEMES.md says what a theme holds.
 */
import type { Theme, ThemeProblem } from '@harness/contracts'
import { builtInThemes } from '@harness/themes'
import { useEffect, useSyncExternalStore } from 'react'
import { onLook, shownLook, type Look } from '../../theme'
import { onThemes, themesView, watchThemes } from './store'

export { chooseTheme, restoreSelection, themeColours } from './store'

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

/** For whatever draws with `themeColours`: drawn again when a theme is chosen or its file edited. */
export const useThemesView = useView

export const useShownLook = (): Look => useSyncExternalStore(onLook, shownLook)

/** The theme a look is drawn with (the look on the page, unless told which). */
export function useCurrentTheme(look?: Look): Theme {
  const { current } = useView()
  const now = useShownLook()
  return current[look ?? now]
}

/** What is wrong with the chosen theme of a look, with file, key and reason. */
export function useThemeProblems(look?: Look): readonly ThemeProblem[] {
  const { problems } = useView()
  const now = useShownLook()
  return problems[look ?? now]
}
