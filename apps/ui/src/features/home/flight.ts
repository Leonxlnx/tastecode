/**
 * New chat's leaving, when a chat opens from it: its band goes up with its title and becomes the
 * top of the chat, and the others go cell by cell, in the order they are drawn with, from the chat
 * box outwards. All of it lives outside the page's own tree, so the chat opens at once and nothing
 * waits for it. (The chat box's own way there is Composer.tsx's.)
 */
import { reducedMotion } from '../../pages/motion'
import { ORDER } from './paint'
import type { Rgb } from './palette'

/** The bands are gone before the chat is read: their colours are full until then, never grey. */
export const LEAVE_MS = 170
/** In so many pictures. */
export const FRAMES = 9
/** The title and the chat box take a moment longer: they are what the eye follows. */
export const FLIGHT_MS = 240
/** Then the band, which is the chat's head by now, closes to a line under it, and goes. */
const CLOSE_MS = 60
const FADE_MS = 40
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
/** How long a chat that is slow to appear is waited for before the title gives up, in frames. */
const PATIENCE = 60

let leavingAt = -Infinity

/** A chat opens from the page: if the page goes for it, its drawing withdraws. */
export const homeLeaves = () => void (leavingAt = performance.now())

/** Where the page's bend is, and what its drawing is made of. */
export interface Leaving {
  x: number
  y: number
  cell: number
  ground: Rgb
}

/**
 * The bands going, as a strip of pictures one under the other: in each, more of the page's own ground
 * lies over them. A cell goes by its distance from the bend and its turn in the dither, so the edge
 * that runs outwards is made of the same cells as the light. One pixel per cell.
 */
export function filmOf(width: number, height: number, { x, y, cell, ground }: Leaving) {
  const columns = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const pixels = new Uint8ClampedArray(columns * rows * FRAMES * 4)
  const view = new Uint32Array(pixels.buffer)
  const [r, g, b] = ground
  const colour = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
  const far = Math.max(1, Math.hypot(Math.max(x, width - x), Math.max(y, height - y)))
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const from = Math.hypot((column + 0.5) * cell - x, (row + 0.5) * cell - y) / far
      const turn = 0.62 * from + 0.38 * ORDER[((row & 7) << 3) | (column & 7)]!
      const first = Math.min(FRAMES - 1, Math.floor(turn * FRAMES))
      for (let frame = first; frame < FRAMES; frame++)
        view[(frame * rows + row) * columns + column] = colour
    }
  return { columns, rows, pixels }
}

function film(width: number, height: number, leaving: Leaving): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas')
  const ink = canvas.getContext('2d')
  if (!ink) return null
  const { columns, rows, pixels } = filmOf(width, height, leaving)
  canvas.className = 'f-home-leave__film'
  canvas.width = columns
  canvas.height = rows * FRAMES
  ink.putImageData(new ImageData(pixels, columns, rows * FRAMES), 0, 0)
  canvas.style.width = `${columns * leaving.cell}px`
  canvas.style.height = `${rows * FRAMES * leaving.cell}px`
  return canvas
}

/**
 * The page goes: its stage, with its pictures as they are, moves into a layer behind the page
 * that takes its place, and goes there. Called while the page is still in the document.
 */
export function carryOff(section: HTMLElement, leaving: Leaving) {
  const was = leavingAt
  leavingAt = -Infinity
  const body = section.parentElement
  const stage = section.querySelector<HTMLElement>(':scope > .f-home__stage')
  if (!body || !stage?.animate || performance.now() - was > 1500 || reducedMotion()) return
  const { clientWidth: width, clientHeight: height } = section
  if (width === 0 || document.hidden) return
  const layer = document.createElement('div')
  layer.className = 'f-home-leave'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  layer.append(stage)
  const cover = film(width, height, leaving)
  if (cover) layer.append(cover)
  body.insertBefore(layer, body.firstChild)
  // The strip moves by one picture at a time, so nothing is drawn while the chat opens.
  const strip = cover ? Math.ceil(height / leaving.cell) * leaving.cell * (FRAMES - 1) : 0
  const out = cover
    ? cover.animate([{ transform: 'none' }, { transform: `translateY(${-strip}px)` }], {
        duration: LEAVE_MS,
        easing: `steps(${FRAMES}, jump-none)`,
        fill: 'forwards',
      })
    : stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, fill: 'forwards' })
  const gone = () => layer.remove()
  void out.finished.then(gone, gone)
  // A window that stops drawing never ends an animation.
  setTimeout(gone, LEAVE_MS * 5)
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
 * A band's level part on a layer over the page, as it stands there, for its way up. Over a wallpaper
 * the level part ends where the light begins (palette.ts: levelPart); a chat's head goes all the way.
 */
function bandOf(title: HTMLElement, zoom: number): HTMLElement | null {
  const words = title.closest<HTMLElement>('.f-home__words')
  const page = title.closest<HTMLElement>('.f-home')
  const slot = title.closest<HTMLElement>('[data-slot]')?.dataset['slot']
  const shape = page?.querySelectorAll<HTMLElement>('.f-home__shape')[Number(slot)]
  if (!words || !page || !shape) return null
  const [from, whole] = [words.getBoundingClientRect(), page.getBoundingClientRect()]
  const copy = document.createElement('div')
  copy.className = 'f-home-carry'
  copy.setAttribute('aria-hidden', 'true')
  Object.assign(copy.style, {
    left: `${whole.left / zoom}px`,
    top: `${from.top / zoom}px`,
    width: `${whole.width / zoom}px`,
    height: `${from.height / zoom}px`,
    background: /rgb[^)]*\)/.exec(shape.style.background)?.[0] ?? shape.style.background,
  })
  return copy
}

/** How much of the chat's head is left of the band when it has closed. */
const STRIP = 6

/**
 * The band goes up with its title and becomes the chat's head; there it closes to a line at the
 * head's foot. It keeps the title's pace, so its name stands on it all the way.
 */
function carryBand(band: HTMLElement, head: DOMRect, zoom: number) {
  const { top, height } = band.getBoundingClientRect()
  const to = (from: number, tall: number) =>
    `translateY(${from}px) scaleY(${(tall * zoom) / Math.max(1, height)})`
  const over = to((head.top - top) / zoom, head.height / zoom)
  const flat = to((head.bottom - top) / zoom - STRIP, STRIP)
  const duration = FLIGHT_MS + CLOSE_MS + FADE_MS
  return band.animate(
    [
      { transform: 'none', opacity: 1, easing: EASE },
      { transform: over, opacity: 1, offset: FLIGHT_MS / duration },
      { transform: flat, opacity: 1, offset: (FLIGHT_MS + CLOSE_MS) / duration },
      { transform: flat, opacity: 0 },
    ],
    { duration, fill: 'both' },
  )
}

/**
 * Carries a band and its title to the top of the chat that opens. Call it before the chat opens. One
 * copy of the title goes there, and there the chat's own takes its place: at no moment are there two
 * of them.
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
  const copy = copyOf(title, text, start, zoom)
  const band = bandOf(title, zoom)
  root.append(...(band ? [band, copy] : [copy]))
  title.style.opacity = '0'
  // Whatever happens, the band has its title again: the page may stay where it is.
  const land = () => {
    copy.remove()
    band?.remove()
    title.style.opacity = ''
  }

  let frames = 0
  const look = () => {
    const target = shownTitle(root)
    if (!target) {
      if (++frames < PATIENCE) return void requestAnimationFrame(look)
      return land()
    }
    const end = target.getBoundingClientRect()
    const scale = parseFloat(getComputedStyle(target).fontSize) / size
    // The chat's title is set in the interface's face: the copy ends as wide as that one is, if it
    // says as much.
    const [own, its] = [lettersOf(copy), lettersOf(target)]
    const same = title.dataset['lines'] !== '2' && title.dataset['cut'] === undefined
    const wide = same && own > 0 && its > 0 ? its / own : scale
    const x = (end.left - start.left) / zoom
    // The first line's middle lands on the middle of the chat's title.
    const y = (end.top + end.height / 2 - start.top) / zoom - (line * scale) / 2
    const head = target.closest('.yl-thread__head')?.getBoundingClientRect()
    const carried = band && head ? carryBand(band, head, zoom) : null
    copy.animate(
      [{ transform: 'none' }, { transform: `translate(${x}px, ${y}px) scale(${wide}, ${scale})` }],
      { duration: FLIGHT_MS, easing: EASE, fill: 'both' },
    )
    // It has its band's ink for as long as it stands on it, and the chat's as that closes.
    const [ink, after] = [copy.style.color, getComputedStyle(target).color]
    const stay = carried ? FLIGHT_MS + CLOSE_MS : FLIGHT_MS
    const turned = copy.animate(
      carried
        ? [{ color: ink }, { color: ink, offset: FLIGHT_MS / stay }, { color: after }]
        : [{ color: ink }, { color: after, offset: 0.5 }, { color: after }],
      { duration: stay, fill: 'both' },
    )
    target.animate([{ opacity: 0 }, { opacity: 0 }], { duration: stay })
    // What stands beside the title comes up as the band closes; the chat itself is there from the
    // first moment, and has its full strength as the last cells of the bands go.
    for (const beside of target.parentElement?.children ?? []) if (beside !== target) comeUp(beside)
    const talk = target.closest('.nd-body')?.querySelector('.yl-thread__scroll')
    talk?.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: LEAVE_MS })
    const seen = () => copy.remove()
    void turned.finished.then(carried ? seen : land, land)
    if (carried) void carried.finished.then(land, land)
    setTimeout(land, FLIGHT_MS * 3)
  }
  requestAnimationFrame(look)
}

const comeUp = (one: Element) =>
  one.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], {
    duration: FLIGHT_MS,
  })
