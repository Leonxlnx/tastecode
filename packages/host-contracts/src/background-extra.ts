/**
 * A picture behind the New chat page (Settings › Appearance › Background). The user picks a file,
 * the window scales it down once and sends it here as a data URL; the desktop host copies it into
 * the app's own data folder, so the original can move or go, and hands it to every window that
 * watches. It never leaves the computer and is never fetched from an address.
 */

/** The longest picture (data URL characters) the host keeps. */
export const BACKGROUND_PICTURE_MAX = 8_000_000

export type BackgroundClientMessage =
  /** Hear `background.state` now and after every change. */
  | { type: 'background.watch' }
  /**
   * Keep this picture, a `data:image/png|jpeg|webp;base64,` URL of at most
   * `BACKGROUND_PICTURE_MAX` characters, in place of the one kept; null removes it.
   */
  | { type: 'background.save'; picture: string | null }

export type BackgroundHostMessage = {
  type: 'background.state'
  /** The kept picture, as a data URL; absent when there is none. */
  picture?: string
}
