import { reducedMotion } from './pages/motion'

const running = new WeakMap<Element, Animation>()

/** What opens by growing to its size (`yl-dd-in` in desktop.css; the model picker's card). */
const GROWS = '.yl-dd, .yl-slash__side-in, .yl-mpi__in'

/** How large a box is drawn just now in a sheet that is still opening; 1 at rest. */
function scaleOf(box: Element) {
  const sheet = box.closest(GROWS)
  return (sheet && parseFloat(getComputedStyle(sheet).scale)) || 1
}

/** A box's height once the sheet it is in has opened. */
export const heightOf = (box: Element) => box.getBoundingClientRect().height / scaleOf(box)

/** Where something in a sheet (or the sheet itself) is once the sheet has opened. */
export function atRest(sheet: HTMLElement, el: Element = sheet) {
  const box = el.getBoundingClientRect()
  const scale = scaleOf(sheet)
  if (scale === 1) return box
  // The point it grows out of stays where it is. (Its `offsetLeft` and `offsetTop` are rounded.)
  const drawn = sheet.getBoundingClientRect()
  const [x = 0, y = 0] = getComputedStyle(sheet).transformOrigin.split(' ').map(parseFloat)
  const left = drawn.left + x * scale
  const top = drawn.top + y * scale
  return new DOMRect(
    left + (box.left - left) / scale,
    top + (box.top - top) / scale,
    box.width / scale,
    box.height / scale,
  )
}

export function gliding(box: Element) {
  return running.get(box)?.playState === 'running'
}

export function glideHeight(box: HTMLElement, last: number, timing: KeyframeAnimationOptions) {
  const under = running.get(box)
  let was = last
  if (under?.playState === 'running') {
    was = heightOf(box)
    under.cancel()
  }
  const now = heightOf(box)
  if (!was || Math.abs(was - now) < 0.5 || reducedMotion()) {
    running.delete(box)
    delete box.dataset['resizing']
    return now
  }
  box.dataset['resizing'] = ''
  const glide = box.animate([{ height: `${was}px` }, { height: `${now}px` }], timing)
  running.set(box, glide)
  glide.finished.then(
    () => {
      if (running.get(box) !== glide) return
      running.delete(box)
      delete box.dataset['resizing']
    },
    () => undefined,
  )
  return now
}
