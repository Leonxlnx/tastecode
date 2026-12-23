import type { WebContents } from 'electron'

/** A page that ran this long after a crash is healthy: its next crash reloads by itself again. */
export const HEALTHY_PAGE_MS = 5 * 60_000

/**
 * A window whose page crashed stays blank, its drawn buttons gone, until something loads it
 * again. Called before such a window is shown.
 */
export function reviveCrashedPage(contents: Pick<WebContents, 'isCrashed' | 'reload'>): void {
  if (contents.isCrashed()) contents.reload()
}

/**
 * The dialog of a window whose page stopped again. Reading the log answers nothing: the window
 * is still blank, without the buttons its page draws, so the question comes back.
 */
export async function askToReload(options: {
  ask: () => Promise<'reload' | 'log' | 'later'>
  reload: () => void
  openLog: () => Promise<void>
  /** Nothing has loaded the page again meanwhile. */
  isBlank: () => boolean
}): Promise<void> {
  do {
    const answer = await options.ask()
    if (answer === 'reload') options.reload()
    if (answer !== 'log') return
    // A log that does not open must not take the way back with it.
    await options.openLog().catch(() => {})
  } while (options.isBlank())
}

export function configureRendererLifecycle(
  contents: Pick<WebContents, 'on' | 'reload' | 'isDestroyed'>,
  options: {
    cancelCaptures: () => void
    /** The page was replaced, so state tied to the old page's listeners is stale. */
    onPageReplaced: () => void
    isQuitting: () => boolean
    onRepeatedCrash: () => void
    now?: () => number
  },
): void {
  const now = options.now ?? Date.now
  let recoveredAt: number | undefined
  // Not did-start-navigation: Electron emits it before will-navigate gets to
  // block a same-window link, and a blocked navigation leaves the old page
  // loaded. did-navigate fires only for a committed main-frame document,
  // reloads included.
  contents.on('did-navigate', () => {
    options.cancelCaptures()
    options.onPageReplaced()
  })
  contents.on('destroyed', options.cancelCaptures)
  contents.on('render-process-gone', () => {
    options.cancelCaptures()
    if (options.isQuitting() || contents.isDestroyed()) return
    // One automatic retry, unless the page ran well for a while since. A broken preload or
    // startup route must not keep restarting the renderer without the user's consent.
    if (recoveredAt !== undefined && now() - recoveredAt < HEALTHY_PAGE_MS) {
      options.onRepeatedCrash()
      return
    }
    recoveredAt = now()
    contents.reload()
  })
}
