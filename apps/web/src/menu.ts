/**
 * What Yolren's menus share (the profile menu, the + menu, the model picker): the
 * highlight that sits on the row you're on.
 */

import { reducedMotion } from './pages/motion'

/** The panel's and the controls' corner radii, from the tokens in desktop.css. */
function radii(element: HTMLElement) {
  const style = getComputedStyle(element)
  return {
    panel: parseFloat(style.getPropertyValue('--yl-r-panel')) || 26,
    control: parseFloat(style.getPropertyValue('--yl-r-control')) || 12,
  }
}

/** Where each highlight sits now (its row's top), while it shows. */
const placed = new WeakMap<HTMLElement, number>()
/** A highlight coming onto a row grows in from a touch smaller as it fades up, as the
    panel's tabs' hover pill does; the one it leaves shrinks back as it fades. */
const SMALL = 'scale(0.96, 0.9)'
const GROW = { duration: 280, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }
const FADE = { duration: 160, easing: 'ease' }

function cameTo(highlight: HTMLElement, top: number) {
  highlight.animate(
    [{ transform: `translateY(${top}px) ${SMALL}` }, { transform: `translateY(${top}px)` }],
    GROW,
  )
  highlight.animate([{ opacity: 0 }, { opacity: 1 }], FADE)
}

/** A still copy of the highlight as it was, shrinking and fading where it was. */
function leftFrom(highlight: HTMLElement, top: number) {
  const copy = highlight.cloneNode() as HTMLElement
  copy.removeAttribute('id')
  highlight.before(copy)
  const done = () => copy.remove()
  copy.animate([{ opacity: 1 }, { opacity: 0 }], { ...FADE, fill: 'forwards' })
  copy
    .animate(
      [{ transform: `translateY(${top}px)` }, { transform: `translateY(${top}px) ${SMALL}` }],
      { ...GROW, fill: 'forwards' },
    )
    .finished.then(done, done)
}

/**
 * Puts a highlight on a row at once (no slide), or hides it. Coming onto a row it grows in
 * there (and the one it left shrinks away), as the tabs' hover pill does. Its corners are
 * the rows' except where it sits close inside a corner of its card or tray: there they're
 * that corner's radius less the gap between them, so they run parallel to it, as the model
 * picker's search field's top corners do. A tray's top meets its card, so only its bottom
 * corners count.
 */
export function light(highlight: HTMLElement | null, row: HTMLElement | null | undefined) {
  if (!highlight) return
  const was = placed.get(highlight)
  if (!row) {
    if (was !== undefined && !reducedMotion()) leftFrom(highlight, was)
    highlight.style.opacity = '0'
    placed.delete(highlight)
    return
  }
  const y = row.offsetTop
  placed.set(highlight, y)
  const moved = was !== y && !reducedMotion()
  if (moved && was !== undefined) leftFrom(highlight, was)
  highlight.style.transform = `translateY(${y}px)`
  highlight.style.height = `${row.offsetHeight}px`
  highlight.style.opacity = '1'
  if (moved) cameTo(highlight, y)
  const holder = row.closest<HTMLElement>('.yl-dd__card, .yl-dd__tray')
  if (!holder) return
  const { panel, control } = radii(holder)
  const box = holder.getBoundingClientRect()
  const at = row.getBoundingClientRect()
  const fit = (gap: number) =>
    gap < panel - control ? Math.min(panel, Math.max(control, panel - gap)) : control
  const top = holder.classList.contains('yl-dd__tray') ? control : fit(at.top - box.top)
  const bottom = fit(box.bottom - at.bottom)
  highlight.style.borderRadius = `${top}px ${top}px ${bottom}px ${bottom}px`
}
