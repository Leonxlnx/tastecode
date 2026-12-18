/**
 * The key that stops every chat's use of the computer from anywhere, and how text names it.
 * The desktop registers the key while a chat uses the computer and writes its label on the
 * pill; the settings and the chat name it with the same label, so every place says the same.
 *
 * A light entry (`@harness/contracts/computer-stop-key`): importing it evaluates no schema, so
 * the desktop shell can read it at start. The root entry re-exports it.
 */

/** The key as an Electron accelerator. Not one Windows or common apps use. */
export const COMPUTER_USE_STOP_KEY = 'Control+Alt+Escape'

/** How text names the key. */
export const COMPUTER_USE_STOP_LABEL = 'Ctrl+Alt+Esc'
