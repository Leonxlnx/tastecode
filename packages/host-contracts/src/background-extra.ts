/**
 * A picture of the person's own as the app's background (Settings › Appearance › Background). The
 * person hands over a file, the window scales it down once and sends it here as a data URL; the
 * desktop host keeps it in the app's own data folder, so the original can move or go. It never
 * leaves the computer and is never fetched from an address.
 *
 * A window draws what is kept straight from the shell, at `tastecode-attachment://background/<id>`:
 * the copy made for drawing if there is one, else the picture itself. `<id>` is the window's own
 * name for it and only tells one picture from the next.
 */

/** The longest picture (data URL characters) the host keeps. */
export const BACKGROUND_PICTURE_MAX = 8_000_000

export type BackgroundClientMessage =
  /** Hear `background.state` now and after every change. */
  | { type: 'background.watch' }
  /**
   * Keep this picture, a `data:image/png|jpeg|webp;base64,` URL of at most
   * `BACKGROUND_PICTURE_MAX` characters, in place of the one kept; null removes it. Either way the
   * copy for drawing goes with the picture it was made from.
   */
  | { type: 'background.save'; picture: string | null }
  /**
   * Keep this copy of the kept picture for drawing, a blurred one for example, so that the next
   * window has nothing to work out; null draws the picture itself. A host from before it does
   * nothing.
   */
  | { type: 'background.shown'; shown: string | null }

export type BackgroundHostMessage = {
  type: 'background.state'
  /** The kept picture, as a data URL; absent when there is none. */
  picture?: string
}
