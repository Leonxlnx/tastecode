import { atRest } from './glide'
import { reducedMotion } from './pages/motion'

function radii(element: HTMLElement) {
  const style = getComputedStyle(element)
  return {
    panel: parseFloat(style.getPropertyValue('--yl-r-panel')) || 26,
    control: parseFloat(style.getPropertyValue('--yl-r-control')) || 12,
  }
}

const placed = new WeakMap<HTMLElement, number>()
/** A light's way in, for as long as it runs. */
const coming = new WeakMap<HTMLElement, Animation[]>()
const SMALL = 'scale(0.96, 0.9)'
const GROW = { duration: 280, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }
const FADE = { duration: 160, easing: 'ease' }

function cameTo(highlight: HTMLElement, top: number) {
  coming.set(highlight, [
    highlight.animate(
      [{ transform: `translateY(${top}px) ${SMALL}` }, { transform: `translateY(${top}px)` }],
      GROW,
    ),
    highlight.animate([{ opacity: 0 }, { opacity: 1 }], FADE),
  ])
}

/** It goes from as far as it had come: a pointer that is quick is off a row before its light is all
    there. What still ran of its way in ends here, or it would shine on and then be gone at once. */
function leftFrom(highlight: HTMLElement, top: number) {
  const copy = highlight.cloneNode() as HTMLElement
  copy.removeAttribute('id')
  const { opacity, transform } = getComputedStyle(highlight)
  for (const one of coming.get(highlight) ?? []) one.cancel()
  coming.delete(highlight)
  highlight.before(copy)
  const done = () => copy.remove()
  copy.animate([{ opacity }, { opacity: 0 }], { ...FADE, fill: 'forwards' })
  copy
    .animate([{ transform }, { transform: `translateY(${top}px) ${SMALL}` }], {
      ...GROW,
      fill: 'forwards',
    })
    .finished.then(done, done)
}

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
  const sheet = holder.closest<HTMLElement>('.yl-dd') ?? holder
  const box = atRest(sheet, holder)
  const at = atRest(sheet, row)
  const fit = (gap: number) =>
    gap < panel - control ? Math.min(panel, Math.max(control, panel - gap)) : control
  const top = holder.classList.contains('yl-dd__tray') ? control : fit(at.top - box.top)
  const bottom = fit(box.bottom - at.bottom)
  // A card of one row: its two ends share the row's height.
  const share = Math.min(1, row.offsetHeight / (top + bottom))
  const [up, down] = [top * share, bottom * share].map((one) => Math.floor(one * 100) / 100)
  highlight.style.borderRadius = `${up}px ${up}px ${down}px ${down}px`
}
