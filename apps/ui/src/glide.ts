/**
 * A box's height gliding from where it's drawn to where it now rests: the menus' lists as a
 * search narrows them (the model picker, ChoiceMenu, the palette, Go to file, the slash
 * menu) and cards whose content changes (the slash menu's card, New project).
 *
 * The one thing to get right (the user's reports: the model list and the slash menu jumped
 * while typing): with a glide still running, the box is drawn at the glide's height, not
 * its own. Read the plain way, the next glide started from a height it was never drawn at
 * and ended on one it doesn't rest at, and the box snapped as it ended. So both ends are
 * read around cancelling the glide under way: where it's drawn just before, where it rests
 * just after.
 */
import { reducedMotion } from './pages/motion'

const running = new WeakMap<Element, Animation>()

/** Whether a height glide from here is under way on the box. */
export function gliding(box: Element) {
  return running.get(box)?.playState === 'running'
}

/**
 * Glides `box` from where it's drawn to where it rests now. `last` is its height as last
 * drawn at rest (0: the first time, so it's simply there). Returns where it rests, to pass
 * as `last` next time. While it glides the box carries `data-resizing` (a list hides its
 * scrollbar then).
 */
export function glideHeight(box: HTMLElement, last: number, timing: KeyframeAnimationOptions) {
  const under = running.get(box)
  let was = last
  if (under?.playState === 'running') {
    was = box.getBoundingClientRect().height
    under.cancel()
  }
  // Exact heights, not whole pixels, so it ends where it rests without a hair's snap.
  const now = box.getBoundingClientRect().height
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
    // Cancelled: the glide that took over owns the box now.
    () => undefined,
  )
  return now
}
