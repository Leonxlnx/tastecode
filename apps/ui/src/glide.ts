import { reducedMotion } from './pages/motion'

const running = new WeakMap<Element, Animation>()

export function gliding(box: Element) {
  return running.get(box)?.playState === 'running'
}

export function glideHeight(box: HTMLElement, last: number, timing: KeyframeAnimationOptions) {
  const under = running.get(box)
  let was = last
  if (under?.playState === 'running') {
    was = box.getBoundingClientRect().height
    under.cancel()
  }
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
    () => undefined,
  )
  return now
}
