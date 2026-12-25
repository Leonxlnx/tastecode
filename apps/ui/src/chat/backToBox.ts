/**
 * A control that goes away as it is pressed (Stop, a waiting message's Remove and Send now) took
 * the focus with it: what was typed next went nowhere. The chat's own box has it from then on, its
 * caret where it was, or after what is written there.
 */
export function backToBox(from: Element | null) {
  const box = from?.closest('.yl-thread')?.querySelector<HTMLElement>('.yl-chat__field')
  if (!box) return
  const picked = window.getSelection()
  const inside = picked?.rangeCount && box.contains(picked.getRangeAt(0).startContainer)
  box.focus({ preventScroll: true })
  if (inside || !picked) return
  picked.selectAllChildren(box)
  picked.collapseToEnd()
}
