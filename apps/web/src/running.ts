/**
 * The page's side of the running marks (icons.tsx's RunningIcon): each mark is a canvas
 * handed to one worker (running.worker.ts, which says why), which draws them all. This
 * tells it what each one is, its colour (the text's where it sits, read again now and then,
 * since a button can change it), whether it can be seen (an IntersectionObserver: one
 * scrolled away or in a folded list isn't drawn), the screen's pixel ratio and reduced
 * motion. It's bundled into the page as a Blob, so it runs from the built app's file://
 * page as from the dev server.
 *
 * Handing a canvas to a worker (`transferControlToOffscreen`) is slow and can't be done
 * twice: 2 to 20ms each, measured, mid-commit, as a chat starts and its marks come up in
 * the sidebar, its tab and its dock. So canvases are kept: a mark that goes gives its
 * canvas back (cleared), the next one takes it, and one is handed over while the page is
 * idle at the start, so the first mark doesn't pay for the worker's first canvas either.
 *
 * Colours are read at the start of a frame (`requestAnimationFrame`), never as a mark is
 * put in: reading a style then (React's commit, with a new page just put in) made the
 * browser work out the whole page's styles there and then, mid-commit, and again for what
 * the rest of the commit changed. At a frame's start that work is the frame's own.
 */
import Painter from './running.worker?worker&inline'
import type { RunningLook, RunningMessage } from './running.worker'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Canvas = { canvas: HTMLCanvasElement; id: number; color: string }

let worker: Worker | undefined
let seen: IntersectionObserver | undefined
let next = 1
/** Canvases handed over and not in use. */
const pool: Canvas[] = []
/** What each mark's place holds. */
const held = new WeakMap<HTMLElement, Canvas>()
/** The canvases in use, by id. */
const live = new Map<number, Canvas>()
const ids = new WeakMap<HTMLCanvasElement, number>()
let reading = 0

const tell = (message: RunningMessage, transfer: Transferable[] = []) =>
  worker?.postMessage(message, transfer)

/** Each live mark's colour, read at the next frame's start and told if it changed (a new
    canvas has none yet: the worker draws it once it has). */
function recolor() {
  if (reading) return
  reading = requestAnimationFrame(() => {
    reading = 0
    for (const mark of live.values()) {
      if (!mark.canvas.isConnected) continue
      const color = getComputedStyle(mark.canvas).color
      if (color === mark.color) continue
      mark.color = color
      tell({ type: 'set', id: mark.id, color })
    }
  })
}

function start() {
  worker = new Painter()
  // The pixel ratio, again whenever it changes (the window moved to another screen, or
  // zoomed): a query for the ratio it is now fires once it isn't.
  const scale = () => {
    tell({ type: 'scale', dpr: devicePixelRatio })
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', scale, {
      once: true,
    })
  }
  scale()
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  const still = () => tell({ type: 'still', still: calm.matches })
  still()
  calm.addEventListener('change', still)
  seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const id = ids.get(entry.target as HTMLCanvasElement)
      // One given back since it was seen stays put away.
      if (id !== undefined && live.has(id)) tell({ type: 'set', id, shown: entry.isIntersecting })
    }
  })
  // A mark's colour is its place's text colour, which a button's state can change.
  setInterval(() => {
    if (!document.hidden && live.size) recolor()
  }, 1000)
}

/** A canvas handed to the worker, put away until a mark takes it. */
function fresh(): Canvas {
  if (!worker) start()
  const canvas = document.createElement('canvas')
  const id = next++
  ids.set(canvas, id)
  const offscreen = canvas.transferControlToOffscreen()
  tell({ type: 'add', id, canvas: offscreen, color: '', kind: 'loop', phase: 0, pace: 1 }, [
    offscreen,
  ])
  return { canvas, id, color: '' }
}

// One ready before any mark needs it, while the page has nothing else to do.
if (typeof requestIdleCallback === 'function')
  requestIdleCallback(() => pool.length || live.size || pool.push(fresh()), { timeout: 5000 })

/**
 * Draws a running mark in `place` (a ref callback's work: it returns the cleanup). A new
 * look for the same place just changes it. Let go, the canvas goes back only once the place
 * is really out of the page: StrictMode and a new look let go and take hold again at once.
 */
export function drawRunning(place: HTMLElement, look: RunningLook) {
  let mark = held.get(place)
  if (mark) tell({ type: 'set', id: mark.id, ...look })
  else {
    mark = pool.pop() ?? fresh()
    held.set(place, mark)
    live.set(mark.id, mark)
    place.append(mark.canvas)
    tell({ type: 'set', id: mark.id, shown: true, ...look })
    seen?.observe(mark.canvas)
    recolor()
  }
  const mine = mark
  return () => {
    setTimeout(() => {
      if (place.isConnected || held.get(place) !== mine) return
      held.delete(place)
      seen?.unobserve(mine.canvas)
      live.delete(mine.id)
      mine.canvas.remove()
      tell({ type: 'park', id: mine.id })
      pool.push(mine)
    })
  }
}
