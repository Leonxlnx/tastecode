/**
 * The person's own themes: files in the app's themes folder, read, checked and watched by
 * the app's server (`themes.*` there), told to the window whole on every change. Which one is
 * chosen is the window's (features/themes); the server only keeps the files.
 */
import type { Theme } from '@harness/contracts'

export type ThemesState = {
  /** False until the server has listed them. */
  known: boolean
  /** This window's server keeps themes. False: there's nowhere to keep them. */
  available: boolean
  list: Theme[]
  /** Where the files are, for "Show in folder". */
  folder?: string
}

/** A theme to write: what its file holds, and the files beside it. */
export type ThemeDraft = {
  /** Absent: made from its name. */
  id?: string
  theme: Record<string, unknown>
  program?: string
  /** Wallpaper programs by the file name the theme gives them. */
  programs?: Record<string, string>
  /** Base64. */
  pictures?: { name: string; data: string }[]
  /** Write over the theme `id` names. */
  replace?: boolean
}

/** Window → engine. */
export type ThemesClientMessage =
  /** Start hearing about themes: answered with `themes.state` at once and on every change. */
  | { type: 'themes.watch' }
  /** Each of these is answered once, by its id (`themes.done`). */
  | { type: 'themes.save'; id: string; draft: ThemeDraft }
  | { type: 'themes.duplicate'; id: string; theme: string; name: string }
  | { type: 'themes.delete'; id: string; theme: string }
  | { type: 'themes.picture'; id: string; theme: string; name: string }

/** Engine → window. */
export type ThemesHostMessage =
  | { type: 'themes.state'; themes: ThemesState }
  | {
      type: 'themes.done'
      id: string
      theme?: Theme
      picture?: { mimeType: string; data: string }
      /** Why it did not happen, in the server's words. */
      error?: string
    }
