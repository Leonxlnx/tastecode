/**
 * The system's own names for what Yolren hands over to it, so each platform reads as its
 * own: Finder and the Trash on macOS, File Explorer and the Recycle Bin on Windows, plainer
 * words on Linux, where the file manager varies.
 */

const platform = window.yolren?.platform ?? (navigator.userAgent.includes('Mac') ? 'darwin' : 'web')
const MAC = platform === 'darwin'
export const WINDOWS = platform === 'win32'

/** A menu item that opens the file manager on a file, selected. */
export const REVEAL = MAC
  ? 'Reveal in Finder'
  : WINDOWS
    ? 'Reveal in File Explorer'
    : 'Show in folder'

/** A button that opens the file manager on a file or folder. */
export const SHOW_IN = MAC ? 'Show in Finder' : WINDOWS ? 'Show in File Explorer' : 'Show in folder'

/** Where a file goes when it's deleted, and can be brought back from. */
export const TRASH = WINDOWS ? 'Recycle Bin' : 'Trash'

/** Moving a file there from the keyboard: ⌘⌫ on a Mac, Delete elsewhere (either works). */
export const TRASH_KEYS = MAC ? '⌘⌫' : 'Delete'
