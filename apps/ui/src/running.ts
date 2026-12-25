import Painter from './running.worker?worker&inline'
import type { RunningLook, RunningMessage } from './running.worker'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Canvas = { canvas: HTMLCanvasElement; id: number; color: string }

let worker: Worker | undefined
let seen: IntersectionObserver | undefined
let next = 1
const pool: Canvas[] = []
const held = new WeakMap<HTMLElement, Canvas>()
const live = new Map<number, Canvas>()
const ids = new WeakMap<HTMLCanvasElement, number>()
let reading = 0

const tell = (message: RunningMessage, transfer: Transferable[] = []) =>
  worker?.postMessage(message, transfer)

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
  // The breathing logos (.yl-working) go by the attribute.
  const away = () => {
    const now = !document.hasFocus()
    document.documentElement.toggleAttribute('data-away', now)
    tell({ type: 'away', away: now })
  }
  away()
  addEventListener('focus', away)
  addEventListener('blur', away)
  seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const id = ids.get(entry.target as HTMLCanvasElement)
      if (id !== undefined && live.has(id)) tell({ type: 'set', id, shown: entry.isIntersecting })
    }
  })
  setInterval(() => {
    if (!document.hidden && live.size) recolor()
  }, 1000)
}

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

if (typeof requestIdleCallback === 'function')
  requestIdleCallback(() => pool.length || live.size || pool.push(fresh()), { timeout: 5000 })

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
