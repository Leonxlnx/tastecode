/**
 * What New chat and its chat box tell each other. The box stands on the page as the page's layout
 * says (Home.tsx) and glides from there to its place in the chat (Composer.tsx); the arrow keys go
 * from the empty box to the page's chats and back.
 */

let from: { rect: DOMRect; at: number } | null = null

/** The page's box goes to a chat: that chat's box glides from here. */
export function boxLeaves(rect: DOMRect) {
  from = { rect, at: performance.now() }
}

/** Where the box of a chat that just opened comes from, once; none when it was not from here. */
export function boxCameFrom(): DOMRect | null {
  const was = from
  from = null
  return was && performance.now() - was.at < 800 ? was.rect : null
}

const pageOf = (el: Element) => el.closest('.nd-body')

export const boxOn = (page: Element | null) =>
  page?.querySelector<HTMLFormElement>(':scope > .yl-chat') ?? null

/** Arrow Up in the empty box: to the chat right over it. Answers whether there is one. */
export function enterHome(box: Element): boolean {
  const next = pageOf(box)?.querySelector<HTMLElement>(
    ':scope > .f-home [data-home-item][data-nearest]',
  )
  if (!next || next.getClientRects().length === 0) return false
  next.focus({ preventScroll: true })
  return document.activeElement === next
}

/** Back to the box, from a chat on the page. */
export function backToBox(el: Element) {
  boxOn(pageOf(el))?.querySelector<HTMLElement>('.yl-chat__field')?.focus({ preventScroll: true })
}
