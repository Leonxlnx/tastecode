/**
 * Where the keyboard's focus goes when something opens or closes over a page (NewDesign.tsx):
 * New chat opened, the first-run sheet put away, Settings closed. Without a target the focus
 * fell to <body>, and the next Tab started again at the sidebar's first button.
 */

/** Whether an element takes typed text: a field, a text area, an editable region. */
export const typesText = (el: Element) =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLElement && el.isContentEditable)

/** Whether an element can take the focus now: in the page, not inside an inert or hidden part
    (a folded sidebar is inert), not disabled. */
export function reachable(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected || el === el.ownerDocument.body) return false
  if (el.closest('[inert], [hidden]')) return false
  return !(el instanceof HTMLButtonElement && el.disabled)
}

/**
 * Whether the focus may be moved now: not while the user types somewhere else (a field that is
 * still there and reachable keeps it). `leaving` is what is closing; a field inside it doesn't
 * count, it goes away.
 */
export function mayMoveFocus(doc: Document = document, leaving?: Element | null): boolean {
  const active = doc.activeElement
  if (!active || active === doc.body) return true
  if (leaving?.contains(active)) return true
  return !(typesText(active) && reachable(active))
}

/** Whether the first start's sheet is up, on this page or over the window: it keeps the focus. */
export const firstRunUp = (page: Element | null | undefined) =>
  !!page?.querySelector('.f-agentset-welcome') || !!document.querySelector('dialog.f-onboard[open]')

/** The chat box of the page that is shown, unless the first-run sheet is up on it. */
export function shownChatBox(root: ParentNode | null | undefined): HTMLElement | null {
  const page = root?.querySelector('.yl-page[data-on]')
  if (!page || firstRunUp(page)) return null
  // Leave focus alone while this page is inert.
  const field = page.querySelector<HTMLElement>('.yl-chat__field')
  return field?.closest('[inert]') ? null : field
}

/** The address field of the shown page's Browser (a Browser tab), if it is drawn yet. */
export function shownAddress(root: ParentNode | null | undefined): HTMLInputElement | null {
  return (
    root
      ?.querySelector('.yl-page[data-on]')
      ?.querySelector<HTMLInputElement>('.yl-address__field') ?? null
  )
}

/** The address field of the right panel's Browser while it has no page yet: nothing else to do
    there but type one. */
export function emptyPanelAddress(root: ParentNode | null | undefined): HTMLInputElement | null {
  const field = root?.querySelector<HTMLInputElement>(
    '.yl-panel .yl-pane[data-on] .yl-address__field',
  )
  return field && !field.value && !field.closest('[inert]') ? field : null
}

/** What the shown page types into: its chat box, else its Browser's address field. (A
    Terminal tab's prompt takes the focus itself when its tab comes up: Terminal.tsx.) */
export function shownField(root: ParentNode | null | undefined): HTMLElement | null {
  return shownChatBox(root) ?? shownAddress(root)
}

/** Where the focus goes back to when Settings closes: what opened it while it is still there
    and can take it, else the shown page's chat box. */
export function afterSettings(
  opener: Element | null | undefined,
  root: ParentNode | null | undefined,
): HTMLElement | null {
  return reachable(opener) ? opener : shownChatBox(root)
}
