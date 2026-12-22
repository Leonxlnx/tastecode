/**
 * New chat's leaving, when a chat opens from it: the drawing opens outwards from its bend and fades
 * behind the chat, and the chat's title goes from its band to the top of the chat. Both are copies
 * that live outside the page's own tree and only move and fade, so the chat opens at once and
 * nothing waits for them. (The chat box's own way there is Composer.tsx's.)
 */
import { reducedMotion } from '../../pages/motion'

export const LEAVE_MS = 380
/** The title is in its place well before the drawing has gone: it is what the eye follows. */
export const FLIGHT_MS = 260
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** How long a chat that is slow to appear is waited for before the title gives up, in frames. */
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
      { opacity: 0.24, offset: 0.36 },
      { scale: 1.16, opacity: 0 },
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

/** The title in the clothes of `one`, on a layer over the page, standing where `one` stands. */
function copyOf(one: HTMLElement, text: string, rect: DOMRect, zoom: number): HTMLElement {
  const style = getComputedStyle(one)
  const copy = document.createElement('div')
  copy.className = 'f-home-flight'
  copy.setAttribute('aria-hidden', 'true')
  for (const name of ['lines', 'cut']) {
    const value = one.dataset[name]
    if (value !== undefined) copy.dataset[name] = value
  }
  copy.textContent = text
  Object.assign(copy.style, {
    left: `${rect.left / zoom}px`,
    top: `${rect.top / zoom}px`,
    width: `${rect.width / zoom}px`,
    font: style.font,
    letterSpacing: style.letterSpacing,
    color: style.color,
  })
  return copy
}

/** How wide a title's letters are, also where its box cuts them. */
function lettersOf(title: HTMLElement): number {
  const all = document.createRange()
  all.selectNodeContents(title)
  return all.getBoundingClientRect().width
}

/**
 * Carries a band's title to the top of the chat that opens. Call it before the chat opens. Two
 * copies go the same way, one as the band has it and one as the chat does, and the second takes
 * over on the way: at the end it is the chat's own title to the pixel, so nothing jumps.
 */
export function flyTitle(title: HTMLElement) {
  const root = title.closest('.nd')
  if (!root?.animate || reducedMotion() || document.hidden) return
  // Rects are the window's pixels; a zoomed interface lays its boxes out in its own.
  const zoom = (title as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  const text = title.textContent ?? ''
  const start = title.getBoundingClientRect()
  const { fontSize, lineHeight } = getComputedStyle(title)
  const size = parseFloat(fontSize)
  const line = parseFloat(lineHeight) || size * 1.14
  const large = copyOf(title, text, start, zoom)
  root.append(large)
  title.style.opacity = '0'
  // Whatever happens, the band has its title again: the page may stay where it is.
  const land = (...copies: HTMLElement[]) => {
    for (const copy of copies) copy.remove()
    title.style.opacity = ''
  }

  let frames = 0
  const look = () => {
    const target = shownTitle(root)
    if (!target) {
      if (++frames < PATIENCE) return void requestAnimationFrame(look)
      return land(large)
    }
    const end = target.getBoundingClientRect()
    const small = copyOf(target, target.textContent ?? '', end, zoom)
    root.append(small)
    const scale = parseFloat(getComputedStyle(target).fontSize) / size
    // The two are of different faces: each letter is over its own when both are as wide.
    const [own, its] = [lettersOf(large), lettersOf(small)]
    const wide = title.dataset['lines'] !== '2' && own > 0 && its > 0 ? its / own : scale
    const x = (end.left - start.left) / zoom
    // The first line's middle lands on the middle of the chat's title, in both copies.
    const y = (end.top + end.height / 2 - start.top) / zoom - (line * scale) / 2
    const timing = { duration: FLIGHT_MS, easing: EASE, fill: 'both' } as const
    const flight = large.animate(
      [{ transform: 'none' }, { transform: `translate(${x}px, ${y}px) scale(${wide}, ${scale})` }],
      timing,
    )
    const from = (line - end.height / zoom / scale) / 2
    small.animate(
      [
        {
          transform: `translate(${-x}px, ${(start.top - end.top) / zoom + from}px) scale(${1 / wide}, ${1 / scale})`,
        },
        { transform: 'none' },
      ],
      timing,
    )
    const fade = { duration: FLIGHT_MS, fill: 'both' } as const
    large.animate(
      [{ opacity: 1 }, { opacity: 1, offset: 0.2 }, { opacity: 0, offset: 0.6 }, { opacity: 0 }],
      fade,
    )
    small.animate(
      [{ opacity: 0 }, { opacity: 0, offset: 0.12 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }],
      fade,
    )
    target.animate([{ opacity: 0 }, { opacity: 0 }], { duration: FLIGHT_MS })
    // What stands beside the title comes with it: no hole waits for the title to arrive.
    for (const beside of target.parentElement?.children ?? [])
      if (beside !== target)
        beside.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], {
          duration: FLIGHT_MS,
        })
    const done = () => land(large, small)
    void flight.finished.then(done, done)
    setTimeout(done, FLIGHT_MS * 3)
  }
  requestAnimationFrame(look)
}
