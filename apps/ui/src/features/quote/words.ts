/** Words of a reply as a quote in a message: plain text that every agent reads the same way. */
export function quoteOf(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trimEnd())
  while (lines.length > 0 && !lines[0]) lines.shift()
  while (lines.length > 0 && !lines.at(-1)) lines.pop()
  return lines.map((line) => (line ? `> ${line}` : '>')).join('\n')
}

/** The reply an element of the transcript stands in. */
const replyOf = (node: Node | null): Element | null =>
  (node instanceof Element ? node : node?.parentElement)?.closest('.yl-md') ?? null

/** What is selected inside one reply of `thread`, and where it stands on the screen. */
export function selectedIn(thread: Element): { text: string; box: DOMRect } | null {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const reply = replyOf(selection.anchorNode)
  if (!reply || !thread.contains(reply)) return null
  const range = selection.getRangeAt(0)
  // Dragged on past the reply's end, as a triple click on its last line does: still that reply.
  if (replyOf(selection.focusNode) !== reply && !range.intersectsNode(reply)) return null
  const other = replyOf(selection.focusNode)
  if (other && other !== reply) return null
  const text = selection.toString()
  return text.trim() ? { text, box: range.getBoundingClientRect() } : null
}
