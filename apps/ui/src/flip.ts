import { reducedMotion } from './pages/motion'

/** Where a row was, for a list that comes in anew: it fades in instead of gliding from there. */
export const beforeKey = (key: string) => `before ${key}`

export type Snapshot = Map<string, { box: DOMRect; copy?: HTMLElement; item?: HTMLElement }>

const EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
const SHIFT: KeyframeAnimationOptions = { duration: 340, easing: EASE, id: 'flip' }
const LEAVE: KeyframeAnimationOptions = { duration: 160, easing: 'ease-in', fill: 'forwards' }
export const QUICK_LEAVE: KeyframeAnimationOptions = {
  duration: 110,
  easing: 'ease-out',
  fill: 'forwards',
}
const ARRIVE_AT = 70
const ARRIVE_STEP = 16
const ARRIVE_MAX = 10

function shown(item: HTMLElement) {
  return item.getClientRects().length > 0 && !item.closest('.yl-acc:not([data-open])')
}

/** Whether a row can be seen there. One above or below the window needs no motion: three hundred
    that leave a long list together took a picture each, and the window stood still for that. */
const inView = ({ top, bottom }: DOMRect) => bottom >= 0 && top <= window.innerHeight

export function stillCopy(item: HTMLElement) {
  const copy = item.cloneNode(true) as HTMLElement
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [data-flip]')]) {
    // An icon finds its own mask by its id.
    if (!el.closest('svg')) el.removeAttribute('id')
    el.removeAttribute('data-flip')
  }
  copy.removeAttribute('data-dragged')
  // Nothing in it comes in a second time (desktop.css).
  copy.classList.add('yl-still')
  copy.setAttribute('aria-hidden', 'true')
  copy.inert = true
  return copy
}

/** Where the rows are. The still pictures come later (`play`), of the rows that left and only of
    those: opening a chat took one of every row in the list, for nothing. */
export function snapshot(root: HTMLElement, extra: Snapshot = new Map()): Snapshot {
  const from: Snapshot = new Map()
  for (const item of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    if (!shown(item)) continue
    from.set(item.dataset['flip']!, { box: item.getBoundingClientRect(), item })
  }
  for (const [key, place] of extra) from.set(key, place)
  return from
}

export function play(root: HTMLElement, from: Snapshot, leave: KeyframeAnimationOptions = LEAVE) {
  if (reducedMotion()) return
  const used = new Set<string>()
  let arrived = 0
  for (const running of root.getAnimations({ subtree: true }))
    if (running.id === 'flip') running.cancel()
  const items = [...root.querySelectorAll<HTMLElement>('[data-flip]')].filter(shown)
  const boxes = items.map((item) => item.getBoundingClientRect())
  const origin = root.getBoundingClientRect()
  for (const [i, item] of items.entries()) {
    const key = item.dataset['flip']!
    const was = from.get(key)
    if (!was) {
      if (!inView(boxes[i]!)) continue
      const before = from.get(beforeKey(key))
      const now = boxes[i]!
      // It stood here before the list came in: it stays.
      if (
        before &&
        Math.abs(before.box.left - now.left) < 0.5 &&
        Math.abs(before.box.top - now.top) < 0.5
      ) {
        used.add(beforeKey(key))
        continue
      }
      item.animate(
        [
          { opacity: 0, translate: '0 -3px' },
          { opacity: 1, translate: '0 0' },
        ],
        {
          duration: 200,
          easing: 'ease-out',
          // One that stood elsewhere is seen going there: no gap before it is back.
          delay: before ? 0 : ARRIVE_AT + Math.min(arrived++, ARRIVE_MAX) * ARRIVE_STEP,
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
    if (!inView(was.box) && !inView(now)) continue
    if (Math.abs(dy) > now.height * 1.5) item.style.zIndex = '2'
    const reset = () => (item.style.zIndex = '')
    item
      .animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], SHIFT)
      .finished.then(reset, reset)
  }
  for (const [key, { box, item, copy: made }] of from) {
    if (used.has(key) || !inView(box)) continue
    // React lets go of a row whole, so it still looks as it did when it was listed.
    const copy = made ?? (item && stillCopy(item))
    if (!copy) continue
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
