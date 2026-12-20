import { reducedMotion } from './pages/motion'

function radii(element: HTMLElement) {
  const style = getComputedStyle(element)
  return {
    panel: parseFloat(style.getPropertyValue('--yl-r-panel')) || 26,
    control: parseFloat(style.getPropertyValue('--yl-r-control')) || 12,
  }
}

const placed = new WeakMap<HTMLElement, number>()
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
