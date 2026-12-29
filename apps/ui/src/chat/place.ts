/**
 * What stands at the top of a chat's view, found again after the column was laid out for another
 * width: every message above it is taller or shorter then, so a scroll place in pixels is another
 * message's. Kept as the way down to it (its turn, its row, the paragraph in that), with how much
 * of each is above the view.
 */
type Step = {
  el: Element
  /** Its place among what is drawn beside it, and the message it is, if it is drawn anew. */
  at: number
  item: string | undefined
  /** How much of its height is above the view, or how far below the view's top it starts. */
  above: number
  below: number
}

/** The column was laid out for another width and the view is where it was in it: the turn window
    draws what is on the screen now (window.ts). */
export const REWRAPPED = 'yl-rewrapped'

export type Place = { turn: string | null; steps: Step[] }

/** A paragraph this far under the view's top still says better where that is than the reply it
    is in (px). */
const NEXT = 64
/** Smaller than this, what is in it no longer matters (px). */
const LINES = 48
const DEEP = 8

const idOf = (el: Element) => (el as HTMLElement).dataset['item']

/** Where an element ends; one that has no box of its own (a turn's) where its last row does. */
function bottomOf(el: Element): number | null {
  if (el.getClientRects().length) return el.getBoundingClientRect().bottom
  for (let at = el.lastElementChild; at; at = at.previousElementSibling)
    if (at.getClientRects().length) return at.getBoundingClientRect().bottom
  return null
}

/** The first of `list` that ends below `line`, or -1. They stand under each other, so half of what
    is left goes with each look: Find has 2,000 turns in the page. */
function firstBelow(list: HTMLCollection, line: number): number {
  let from = 0
  let to = list.length
  let found = -1
  while (from < to) {
    const mid = (from + to) >> 1
    let at = mid
    let bottom: number | null = null
    while (at < to && (bottom = bottomOf(list[at]!)) === null) at++
    if (bottom === null) to = mid
    else if (bottom > line) {
      found = at
      to = mid
    } else from = at + 1
  }
  return found
}

/** What stands at the top of `box`, or null where no message does (a space, an empty chat). */
export function placeAt(box: HTMLElement, column: HTMLElement): Place | null {
  const line = box.getBoundingClientRect().top
  const at = firstBelow(column.children, line)
  const first = column.children[at] as HTMLElement | undefined
  if (!first || first.dataset['space'] !== undefined) return null
  const turn = first.dataset['turn'] ?? null
  const steps: Step[] = []
  let list = turn === null ? column.children : first.children
  for (let deep = 0; deep < DEEP; deep++) {
    const index = firstBelow(list, line)
    const el = list[index]
    if (!el) break
    // One that has no box of its own is only on the way.
    if (!el.getClientRects().length) {
      steps.push({ el, at: index, item: idOf(el), above: 0, below: 0 })
      list = el.children
      continue
    }
    const { top, height } = el.getBoundingClientRect()
    // Words in a line, not a block of their own: the paragraph says where it is.
    if (deep > 0 && (top - line > NEXT || getComputedStyle(el).display.startsWith('inline'))) break
    steps.push({
      el,
      at: index,
      item: idOf(el),
      above: top < line && height > 0 ? (line - top) / height : 0,
      below: Math.max(0, top - line),
    })
    if (top > line || height < LINES) break
    list = el.children
  }
  return steps.length ? { turn, steps } : null
}

/** Whether what stood there is still the one in the page (a turn that ends is drawn anew). */
export const placeStands = (place: Place) => place.steps.at(-1)!.el.isConnected

/** How far `box` has to scroll for that to stand where it did, or null: it isn't in the page. */
export function awayFrom(place: Place, box: HTMLElement, column: HTMLElement): number | null {
  let parent: Element | null =
    place.turn === null
      ? column
      : column.querySelector(`:scope > [data-turn="${CSS.escape(place.turn)}"]`)
  let found: Step | null = null
  let there: Element | null = null
  for (const step of place.steps) {
    let el: Element | undefined = step.el
    if (!el.isConnected) {
      el = parent?.children[step.at]
      if (el?.tagName !== step.el.tagName || idOf(el) !== step.item) break
    }
    parent = el
    if (!el.getClientRects().length) continue
    found = step
    there = el
  }
  if (!found || !there) return null
  const { top, height } = there.getBoundingClientRect()
  return top + found.above * height - found.below - box.getBoundingClientRect().top
}
