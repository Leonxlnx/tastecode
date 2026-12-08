/**
 * Smooth reshuffles for a list whose items move between renders (the sidebar's chats):
 * note where every [data-flip] item is, change things, then each item glides from its old
 * place to its new one, new ones fade in a beat later, one after another, and gone ones
 * fade out as still copies where they were while the rest closes up under them.
 *
 * An item inside a folded accordion (.yl-acc without data-open) counts as gone, so a chat
 * moving into a shut project fades out where it was rather than flying into nothing.
 */
import { reducedMotion } from './pages/motion'

export type Snapshot = Map<string, { box: DOMRect; copy?: HTMLElement }>

const EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
const SHIFT: KeyframeAnimationOptions = { duration: 340, easing: EASE, id: 'flip' }
const LEAVE: KeyframeAnimationOptions = { duration: 160, easing: 'ease-in', fill: 'forwards' }
/** A quick fade, for a row the others close up under at once. */
export const QUICK_LEAVE: KeyframeAnimationOptions = {
  duration: 110,
  easing: 'ease-out',
  fill: 'forwards',
}
/** New items: after the leaving ones have mostly gone, each a little after the last. */
const ARRIVE_AT = 70
const ARRIVE_STEP = 16
const ARRIVE_MAX = 10

/** On view: drawn, and not inside a folded accordion. */
function shown(item: HTMLElement) {
  return item.getClientRects().length > 0 && !item.closest('.yl-acc:not([data-open])')
}

/** A still copy of an item, to fade out where it was. */
export function stillCopy(item: HTMLElement) {
  const copy = item.cloneNode(true) as HTMLElement
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [data-flip]')]) {
    el.removeAttribute('id')
    el.removeAttribute('data-flip')
  }
  copy.removeAttribute('data-dragged')
  // Still: an item that rises in as it mounts would otherwise vanish and rise in again.
  copy.style.animation = 'none'
  copy.setAttribute('aria-hidden', 'true')
  copy.inert = true
  return copy
}

/** Where every item in `root` is now, with a copy of each. `extra`: places to use instead
    (a dragged item's, where it was let go). */
export function snapshot(root: HTMLElement, extra: Snapshot = new Map()): Snapshot {
  const from: Snapshot = new Map()
  for (const item of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    if (!shown(item)) continue
    from.set(item.dataset['flip']!, { box: item.getBoundingClientRect(), copy: stillCopy(item) })
  }
  for (const [key, place] of extra) from.set(key, place)
  return from
}

/** Plays the change since `from`. `leave`: how gone ones fade, when not the usual way (a
    quick fade where the rows closing up would pass under a slow one's words). */
export function play(root: HTMLElement, from: Snapshot, leave: KeyframeAnimationOptions = LEAVE) {
  if (reducedMotion()) return
  const used = new Set<string>()
  let arrived = 0
  // Mid-glide from the last change: measured where it's going, and glides on from where it
  // was seen (the snapshot took it there). Every glide is stopped first and every item then
  // measured, so the page is laid out once: stopped and measured one by one, it was laid out
  // again for each item.
  for (const running of root.getAnimations({ subtree: true }))
    if (running.id === 'flip') running.cancel()
  const items = [...root.querySelectorAll<HTMLElement>('[data-flip]')].filter(shown)
  const boxes = items.map((item) => item.getBoundingClientRect())
  const origin = root.getBoundingClientRect()
  for (const [i, item] of items.entries()) {
    const key = item.dataset['flip']!
    const was = from.get(key)
    if (!was) {
      item.animate(
        [
          { opacity: 0, translate: '0 -3px' },
          { opacity: 1, translate: '0 0' },
        ],
        {
          duration: 200,
          easing: 'ease-out',
          delay: ARRIVE_AT + Math.min(arrived++, ARRIVE_MAX) * ARRIVE_STEP,
          fill: 'backwards',
        },
      )
      continue
    }
    used.add(key)
    const now = boxes[i]!
    const dx = was.box.left - now.left
    const dy = was.box.top - now.top
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    // One travelling past the others goes over them.
    if (Math.abs(dy) > now.height * 1.5) item.style.zIndex = '2'
    const reset = () => (item.style.zIndex = '')
    item
      .animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], SHIFT)
      .finished.then(reset, reset)
  }
  for (const [key, { box, copy }] of from) {
    if (used.has(key) || !copy) continue
    Object.assign(copy.style, {
      position: 'absolute',
      left: `${box.left - origin.left}px`,
      top: `${box.top - origin.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      margin: '0',
      zIndex: '1',
      pointerEvents: 'none',
    })
    root.append(copy)
    const done = () => copy.remove()
    copy
      .animate(
        [
          { opacity: 1, translate: '0 0' },
          { opacity: 0, translate: '0 -3px' },
        ],
        leave,
      )
      .finished.then(done, done)
  }
}
