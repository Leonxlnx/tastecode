/**
 * Escape in a chat: it stops the agent (ChatView.tsx) or closes the chat's find bar
 * (FindBar.tsx), and only when nothing else on the page had a use for the key.
 */

/** An open menu sheet that owns Escape (excludes shader warmup and passive notices). */
export const OPEN_MENU = '.yl-dd:not([data-warm]):not([data-no-escape])'

/** What is up over the chat and takes Escape itself: a menu, the effort slider, a sheet, a
    recording under way in the box. */
const TAKES_ESCAPE = `${OPEN_MENU}, .nd-menu, .nd-effort, dialog[open], [aria-modal], .yl-page[data-on] .f-composer-voice[data-state]`

/** Whether this key is an Escape nobody else used. One that drops a half-typed word of an input
    method is used. */
export const freeEscape = (e: KeyboardEvent) =>
  e.key === 'Escape' &&
  !e.defaultPrevented &&
  !e.isComposing &&
  !document.querySelector(TAKES_ESCAPE)

/**
 * Whether it is a free Escape pressed with the focus nowhere, as a click into the text leaves it,
 * while the chat `part` is in is the one shown. Listened for on the window: what else hears Escape
 * on the page has had it by then. So it goes by where the key was pressed, not by where the focus
 * is now: a field elsewhere that lets go of the focus on Escape used the key itself.
 */
export function looseEscape(e: KeyboardEvent, part: Element | null): boolean {
  if (e.target !== document.body && e.target !== document.documentElement) return false
  if (!part?.closest('.yl-page[data-on]') || part.closest('[inert]')) return false
  return freeEscape(e)
}
