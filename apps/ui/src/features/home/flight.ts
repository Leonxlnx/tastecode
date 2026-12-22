/**
 * New chat's leaving, when a chat opens from it: the drawing opens outwards from its bend and fades
 * behind the chat, and the chat's title goes from its band to the top of the chat. Both are copies
 * that live outside the page's own tree and only move and fade, so the chat opens at once and
 * nothing waits for them. (The chat box's own way there is Composer.tsx's.)
 */
import { reducedMotion } from '../../pages/motion'

export const LEAVE_MS = 480
export const FLIGHT_MS = 540
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** How long a chat that is slow to appear is waited for before the title gives up. */
const PATIENCE = 60

let leavingAt = -Infinity

/** A chat opens from the page: if the page goes for it, its drawing withdraws. */
export const homeLeaves = () => void (leavingAt = performance.now())

/**
 * The page goes: its stage, with its pictures as they are, moves into a layer behind the page
 * that takes its place, opens outwards and fades. Called while the page is still in the document.
 */
export function carryOff(section: HTMLElement, bend: { x: number; y: number }) {
  const was = leavingAt
  leavingAt = -Infinity
  const body = section.parentElement
  const stage = section.querySelector<HTMLElement>(':scope > .f-home__stage')
  if (!body || !stage?.animate || performance.now() - was > 1500 || reducedMotion()) return
  if (section.clientWidth === 0 || document.hidden) return
  const layer = document.createElement('div')
  layer.className = 'f-home-leave'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  layer.append(stage)
  body.insertBefore(layer, body.firstChild)
  stage.style.transformOrigin = `${bend.x}px ${bend.y}px`
  const out = stage.animate(
    [
      { scale: 1, opacity: 1 },
      { opacity: 0.32, offset: 0.4 },
      { scale: 1.22, opacity: 0 },
    ],
    {
      duration: LEAVE_MS,
      easing: EASE,
      fill: 'forwards',
    },
  )
  const gone = () => layer.remove()
  void out.finished.then(gone, gone)
  // A window that stops drawing never ends an animation.
  setTimeout(gone, LEAVE_MS * 3)
}

const shownTitle = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>('.nd-body[data-on] .yl-thread__title')].find(
    (one) => one.getClientRects().length > 0,
  )

/** Carries a band's title to the top of the chat that opens. Call it before the chat opens. */
export function flyTitle(title: HTMLElement) {
  const root = title.closest('.nd')
  if (!root?.animate || reducedMotion() || document.hidden) return
  // Rects are the window's pixels; a zoomed interface lays its boxes out in its own.
  const zoom = (title as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  const start = title.getBoundingClientRect()
  const style = getComputedStyle(title)
  const size = parseFloat(style.fontSize)
  const copy = document.createElement('div')
  copy.className = 'f-home-flight'
  copy.setAttribute('aria-hidden', 'true')
  copy.textContent = title.textContent
  Object.assign(copy.style, {
    left: `${start.left / zoom}px`,
    top: `${start.top / zoom}px`,
    width: `${start.width / zoom}px`,
    font: style.font,
    letterSpacing: style.letterSpacing,
    color: style.color,
  })
  root.append(copy)
  title.style.opacity = '0'

  let frames = 0
  const look = () => {
    const target = shownTitle(root)
    if (!target) {
      if (++frames < PATIENCE) return void requestAnimationFrame(look)
      copy.remove()
      title.style.opacity = ''
      return
    }
    const end = target.getBoundingClientRect()
    const scale = parseFloat(getComputedStyle(target).fontSize) / size
    const x = (end.left - start.left) / zoom
    // The first line's middle lands on the middle of the chat's title.
    const line = (parseFloat(style.lineHeight) || size * 1.14) * scale
    const y = (end.top + end.height / 2 - start.top) / zoom - line / 2
    const timing = { duration: FLIGHT_MS, easing: EASE, fill: 'forwards' } as const
    const flight = copy.animate(
      [{ transform: 'none' }, { transform: `translate(${x}px, ${y}px) scale(${scale})` }],
      timing,
    )
    // The two change places once they stand on each other, or the title is seen twice.
    copy.animate([{ opacity: 1 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], {
      ...timing,
      easing: 'linear',
    })
    target.animate([{ opacity: 0 }, { opacity: 0, offset: 0.78 }, { opacity: 1 }], {
      duration: FLIGHT_MS,
    })
    const done = () => copy.remove()
    void flight.finished.then(done, done)
    setTimeout(done, FLIGHT_MS * 3)
  }
  requestAnimationFrame(look)
}
