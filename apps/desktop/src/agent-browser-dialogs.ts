/**
 * The alert and confirm boxes of a page an agent has. None is shown (disableDialogs, see
 * embedded-browser.ts): nobody is there to answer it, and the agent's click waited for it until
 * it timed out. Chromium answers an alert with OK and a confirm with Cancel, so the agent is told
 * what the page said, or its "Delete" would do nothing without a word.
 */
export type AgentDialog = { kind: 'alert' | 'confirm'; text: string }

/** The newest few since the last answer, each cut: a page may show them in a loop. */
export const MOST_DIALOGS = 5
export const MOST_DIALOG_TEXT = 500

const shown = new WeakMap<object, AgentDialog[]>()

/** The event Electron's own dialog code hears a page's box with (left out of its typings). */
type DialogPage = {
  on(
    event: '-run-dialog',
    listener: (info: { dialogType?: unknown; messageText?: unknown }) => void,
  ): unknown
}

/** Remembers the boxes of an agent's page. */
export function hearAgentDialogs(page: object): void {
  ;(page as DialogPage).on('-run-dialog', ({ dialogType, messageText }) => {
    if (dialogType !== 'alert' && dialogType !== 'confirm') return
    const text = typeof messageText === 'string' ? messageText.slice(0, MOST_DIALOG_TEXT) : ''
    const dialog: AgentDialog = { kind: dialogType, text }
    shown.set(page, [...(shown.get(page) ?? []), dialog].slice(-MOST_DIALOGS))
  })
}

/** The boxes since the last answer; each is told once. */
export function takeAgentDialogs(page: object): AgentDialog[] {
  const dialogs = shown.get(page) ?? []
  shown.delete(page)
  return dialogs
}
