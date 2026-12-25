/**
 * A table that grows row by row while its answer arrives (MarkdownTable.tsx): a longer word makes
 * its column wider, and the columns after it jumped to their new place in one frame. Here they
 * glide there from where they were. Looked at only when a head cell's width changes, after layout
 * (a ResizeObserver), never per arriving text; not when the whole table got more or less room (the
 * window, a panel), which it follows at once.
 */
import { reducedMotion } from '../pages/motion'

/** Past this many rows the columns take their new place at once: every cell glides on its own, and
    hundreds of glides at a time would hold up the words that still arrive. */
const MOST_ROWS = 40

const GLIDE = { duration: 240, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' } as const

/** Watches the table in `box` (its scroller). Gives the end of it. */
export function glideColumns(box: HTMLElement): () => void {
  const heads = () => [...box.querySelectorAll<HTMLElement>('thead th')]
  const leftsOf = (cells: readonly HTMLElement[]) => cells.map((cell) => cell.offsetLeft)
  const rowsOf = () => box.querySelectorAll('tbody > tr').length
  // Read when the observer first reports, after the layout the page makes anyway: read as the table
  // is drawn, each table of a long chat had the whole chat laid out for it (8 s for 1,000 turns).
  let lefts: number[] | null = null
  let rows = 0
  let room = 0
  const watch = new ResizeObserver(() => {
    const was = lefts
    const grew = rowsOf() !== rows
    const space = box.parentElement?.clientWidth ?? 0
    const same = space === room
    lefts = leftsOf(heads())
    rows = rowsOf()
    room = space
    if (
      !was ||
      !grew ||
      !same ||
      rows > MOST_ROWS ||
      was.length !== lefts.length ||
      reducedMotion()
    )
      return
    lefts.forEach((left, at) => {
      const by = was[at]! - left
      if (!by) return
      // Added to a glide still under way, so a second one starts from where the column is.
      for (const cell of box.querySelectorAll<HTMLElement>(`tr > :nth-child(${at + 1})`))
        cell.animate([{ translate: `${by}px 0` }, { translate: '0 0' }], {
          ...GLIDE,
          composite: 'add',
        })
    })
  })
  for (const cell of heads()) watch.observe(cell)
  return () => watch.disconnect()
}
