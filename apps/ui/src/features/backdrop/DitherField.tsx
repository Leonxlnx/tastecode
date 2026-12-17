import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  FieldEngine,
  fieldLayout,
  QUALITY_CELL,
  RAMP,
  type DitherTexture,
  type Look,
  type Metrics,
} from './field'
import type { FieldMessage, FieldReply } from './field.worker'
import FieldWorker from './field.worker?worker&inline'
import '../../styles/features/backdrop.css'
import { onLook, shownLook } from '../../theme'

export type { DitherPalette, DitherTexture, DitherVariant } from './field'

/**
 * A field of light behind a surface (see `field.ts` for how it is drawn). It renders in a
 * shared Web Worker on an OffscreenCanvas, so the main thread only measures, forwards the
 * pointer and says when the field may run; where that is unavailable, the same engine runs
 * here. It stops while hidden, scrolled away, inert (a page tab in the background, the dashboard
 * under the wide panel) or the window is not focused, and is a single still frame with `still`
 * or under reduced motion.
 *
 * One canvas lives as long as the component: texture, cell size, motion and look all reach the
 * engine as messages (a canvas handed to a worker cannot be taken back anyway).
 *
 * Adaptive quality: each engine steps itself down when the machine is busy (see FieldEngine in
 * field.ts). The main thread's share of that judgement comes from here: one shared observer of
 * long animation frames (long tasks where unsupported), summed per second and sent to every
 * running field as "pressure"; its 1 s timer runs only while some field is animating and there
 * is load to report or someone is using the app. When a field reports a new level, the stage is
 * re-sized with coarser cells (QUALITY_CELL).
 *
 * Ported from Sable (`src/art/DitherField.tsx`, commit e21dba1c1). Left out: the launch light,
 * images, the session's band, beats, and Sable's dialog store (here: the `inert` attribute).
 */

// ── the shared worker ──

/** How long an unused worker lingers, so moving between pages does not restart it. */
const WORKER_LINGER = 10_000

let worker: Worker | null = null
let workerBroken = false
let users = 0
let lingerTimer = 0
let nextId = 0
const replies = new Map<number, (r: FieldReply) => void>()
const onBroken = new Set<() => void>()

function acquireWorker(): Worker | null {
  if (workerBroken || typeof Worker !== 'function' || typeof OffscreenCanvas === 'undefined')
    return null
  if (!worker) {
    try {
      worker = new FieldWorker()
    } catch {
      workerBroken = true
      return null
    }
    worker.onmessage = (e: MessageEvent<FieldReply>) => replies.get(e.data.id)?.(e.data)
    worker.onerror = () => {
      // Every field falls back to drawing on the main thread.
      workerBroken = true
      worker?.terminate()
      worker = null
      users = 0
      replies.clear()
      for (const f of onBroken) f()
    }
  }
  clearTimeout(lingerTimer)
  users++
  return worker
}

function releaseWorker() {
  if (--users > 0) return
  users = 0
  clearTimeout(lingerTimer)
  lingerTimer = window.setTimeout(() => {
    if (users > 0 || !worker) return
    worker.terminate()
    worker = null
  }, WORKER_LINGER)
}

// ── main-thread load, shared by every animating field ──

const loadListeners = new Set<(ms: number) => void>()
let loadObserver: PerformanceObserver | null = null
/** Slow input events: presentation back-pressure shows up here, not as long animation frames. */
let eventObserver: PerformanceObserver | null = null
let loadTimer = 0
let loadMs = 0
let loadSent = 0
/** When the user last pointed, typed or scrolled: the frame probe below runs only shortly after. */
let lastInput = 0
const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const
const inUse = () => performance.now() - lastInput < 1500
const markInput = () => {
  lastInput = performance.now()
  armLoad()
}

/**
 * The once-a-second judgement runs only while there is something to judge: load was reported, or
 * someone is using the app. A window left alone has no timer and requests no frames.
 */
function armLoad() {
  if (!loadTimer && loadListeners.size) loadTimer = window.setTimeout(judgeLoad, 1000)
}

function judgeLoad() {
  loadTimer = 0
  const ms = Math.round(loadMs)
  loadMs = 0
  const using = inUse()
  if (using) probeFrames()
  // A quiet second is sent once, then nothing until there is load again.
  if (ms !== 0 || loadSent !== 0) {
    loadSent = ms
    for (const l of loadListeners) l(ms)
  }
  if (ms !== 0 || loadSent !== 0 || using) armLoad()
}

function addLoad(ms: number) {
  loadMs += ms
  armLoad()
}

function watchLoad(fn: (ms: number) => void) {
  loadListeners.add(fn)
  if (loadListeners.size === 1) {
    const types =
      typeof PerformanceObserver === 'function'
        ? (PerformanceObserver.supportedEntryTypes ?? [])
        : []
    const type = types.includes('long-animation-frame')
      ? 'long-animation-frame'
      : types.includes('longtask')
        ? 'longtask'
        : ''
    if (type) {
      loadObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) addLoad(e.duration)
      })
      try {
        loadObserver.observe({ type, buffered: false })
      } catch {
        loadObserver = null
      }
    }
    if (types.includes('event')) {
      eventObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) addLoad(e.duration)
      })
      try {
        eventObserver.observe({
          type: 'event',
          durationThreshold: 104,
          buffered: false,
        } as PerformanceObserverInit)
      } catch {
        eventObserver = null
      }
    }
    for (const t of INPUTS) window.addEventListener(t, markInput, { passive: true, capture: true })
    armLoad()
  }
  return () => {
    loadListeners.delete(fn)
    if (loadListeners.size) return
    loadObserver?.disconnect()
    loadObserver = null
    eventObserver?.disconnect()
    eventObserver = null
    for (const t of INPUTS) window.removeEventListener(t, markInput, { capture: true })
    clearTimeout(loadTimer)
    loadTimer = 0
    loadMs = loadSent = 0
  }
}

/**
 * A late compositor (a busy GPU, or a page that takes long to draw) does not show up as long
 * animation frames, so once a second a few frames are timed with rAF: every gap well past a
 * frame counts as load. Eight frames a second, nothing in between, and only while the app is in
 * use (input within the last 1.5 s), so a window nobody touches asks for no frames at all.
 */
let probing = false
function probeFrames() {
  if (probing || document.hidden) return
  probing = true
  let last = 0
  let n = 0
  const step = (t: number) => {
    if (last && t - last > 50) addLoad(t - last - 16.7)
    last = t
    if (++n < 8 && loadListeners.size) requestAnimationFrame(step)
    else probing = false
  }
  requestAnimationFrame(step)
}

// ── rest: no input for a while, and every field eases to a still frame ──

/** How long the app must be left alone before the fields rest. */
const REST_AFTER = 20_000
const resters = new Set<(rest: boolean) => void>()
const REST_INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const
let lastPoke = 0
let restTimer = 0
let resting = false

/**
 * Input: wake whatever rests and restart the countdown. Cheap enough for every pointer move: one
 * clock read, and a timer only when none is pending.
 */
function poke() {
  lastPoke = performance.now()
  if (resting) {
    resting = false
    for (const r of resters) r(false)
  }
  armRest()
}

function armRest() {
  if (restTimer || !resters.size || resting) return
  restTimer = window.setTimeout(checkRest, Math.max(250, lastPoke + REST_AFTER - performance.now()))
}

function checkRest() {
  restTimer = 0
  if (!resters.size) return
  if (performance.now() - lastPoke < REST_AFTER - 50) return armRest()
  resting = true
  for (const r of resters) r(true)
}

function joinRest(r: (rest: boolean) => void) {
  if (!resters.size) {
    for (const t of REST_INPUTS) window.addEventListener(t, poke, { passive: true, capture: true })
    lastPoke = performance.now()
  }
  resters.add(r)
  if (resting) r(true)
  armRest()
  return () => {
    resters.delete(r)
    if (resters.size) return
    for (const t of REST_INPUTS) window.removeEventListener(t, poke, { capture: true })
    clearTimeout(restTimer)
    restTimer = 0
    resting = false
  }
}

// ── glyph atlas (needs the page's fonts, so it is drawn here and handed to the engine) ──

const atlases = new Map<string, Promise<HTMLCanvasElement>>()

/** White glyphs on transparent, one device-pixel cell each, side by side. */
function glyphAtlas(gw: number, gh: number, dpr: number, font: number) {
  const key = `${gw}x${gh}@${dpr}/${font}`
  let p = atlases.get(key)
  if (!p) {
    const family =
      getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() ||
      'monospace'
    p = (document.fonts?.load(`${font}px ${family}`) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        const c = document.createElement('canvas')
        c.width = gw * RAMP.length
        c.height = gh
        const ctx = c.getContext('2d')
        if (ctx) {
          ctx.fillStyle = '#fff'
          ctx.font = `${font * dpr}px ${family}`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          for (let i = 1; i < RAMP.length; i++)
            ctx.fillText(RAMP[i]!, i * gw + gw / 2, gh / 2 + dpr * 0.5)
        }
        return c
      })
    atlases.set(key, p)
  }
  return p
}

// ── when a field may run ──

/**
 * Whether a field draws: shown on screen, the window visible and in the foreground, and its page
 * not inert (a page tab in the background, or the dashboard under the wide panel).
 */
export function fieldRuns(s: {
  visible: boolean
  hidden: boolean
  parked: boolean
  inert: boolean
}): boolean {
  return s.visible && !s.hidden && !s.parked && !s.inert
}

// ── component ──

interface Port {
  resize(m: Metrics, atlas?: ImageBitmap | HTMLCanvasElement): void
  look(look: Look): void
  pointer(p: [number, number] | null): void
  rest(rest: boolean): void
  state(animate: boolean, running: boolean): void
  pressure(ms: number): void
  texture(t: DitherTexture): void
  dispose(): void
}

interface Props extends Partial<Omit<Look, 'pointer' | 'react' | 'band' | 'ground'>> {
  /** Cell size in CSS pixels (dither texture); large stages may use coarser cells. */
  cell?: number
  /** Draw hairline gaps between cells (dither texture). */
  grid?: boolean
  /** How the field is drawn (default dither). */
  texture?: DitherTexture
  /** Let the vanishing point lean a few percent toward the pointer (animated fields only). */
  pointer?: boolean
  /** One frame, then nothing until the size or look changes. */
  still?: boolean
  opacity?: number
  className?: string
}

/** A window that has lost focus for this long stops drawing until it is back (a short grace, so a
 * focus hop into the panel browser or a native dialog does not flicker the field). */
const PARK_AFTER_BLUR = 400
/** Pointer updates sent to the field at most this often (ms); the field eases toward them anyway. */
const POINTER_MS = 40

export function DitherField({
  variant = 'bloom',
  palette = 'ember',
  cell = 6,
  focus = [0.74, 0.68],
  gain = 1,
  speed = 1,
  seed = 3.7,
  full = false,
  grid = true,
  texture = 'dither',
  pointer = false,
  still = false,
  opacity = 1,
  className,
  spot,
  angle,
  hue,
  sat,
}: Props) {
  // The look and switches are read by the running effect through refs, so a change reaches the
  // engine as a message instead of restarting it; the compiler leaves this component as written.
  'use no memo'
  const wrap = useRef<HTMLDivElement>(null)
  const syncRef = useRef<() => void>(() => {})
  const port = useRef<Port | null>(null)
  const tex = texture
  const [ready, setReady] = useState(false)
  // Bumped when the worker fails, so every field rebuilds on the main thread.
  const [gen, setGen] = useState(0)
  // The ground the field melts into: the page in the shown theme (the designer's light or dark).
  const [ground, setGround] = useState(shownLook)
  useEffect(() => onLook(setGround), [])
  const look: Look = {
    variant,
    palette,
    ground,
    focus,
    gain,
    speed,
    seed,
    full,
    spot,
    angle,
    hue,
    sat,
    react: pointer ? 1 : 0,
  }
  const live = useRef(look)
  live.current = look
  // What the running effect reads when it (re)lays out or decides whether to move.
  const cellRef = useRef(cell)
  cellRef.current = cell
  const texRef = useRef(tex)
  texRef.current = tex
  const animate = !still
  const animRef = useRef(animate)
  animRef.current = animate
  const pointerRef = useRef(pointer)
  pointerRef.current = pointer
  const relayout = useRef<() => void>(() => {})
  /** What the engine was last given, so a message goes out only when it changes. */
  const sent = useRef<{ tex: DitherTexture }>({ tex })

  useEffect(() => {
    const bump = () => setGen((g) => g + 1)
    onBroken.add(bump)
    return () => {
      onBroken.delete(bump)
    }
  }, [])

  useEffect(() => {
    const host = wrap.current
    if (!host) return
    // A canvas handed to a worker cannot be taken back, so each run (mount, or the worker failing) starts with a fresh one.
    const el = document.createElement('canvas')
    host.appendChild(el)
    let disposed = false
    let quality = 0
    const onQuality = (level: number) => {
      if (disposed || level === quality) return
      quality = level
      host.dataset['quality'] = String(level)
      resize()
    }
    const onFrame = (first: boolean, ms: number | null) => {
      if (disposed) return
      if (first) setReady(true)
      // Frame cost, for tuning: document.querySelector('.yl-backdrop').dataset.ms
      if (ms != null) host.dataset['ms'] = ms.toFixed(2)
    }

    const w = 'transferControlToOffscreen' in el ? acquireWorker() : null
    let p: Port
    if (w) {
      const id = ++nextId
      const post = (m: FieldMessage, transfer?: Transferable[]) => w.postMessage(m, transfer ?? [])
      const off = el.transferControlToOffscreen()
      replies.set(id, (r) => (r.quality != null ? onQuality(r.quality) : onFrame(r.first, r.ms)))
      post({ type: 'init', id, canvas: off, texture: texRef.current, look: live.current }, [off])
      host.dataset['thread'] = 'worker'
      p = {
        // The atlas is a fresh bitmap per field and is handed over, not copied: a copied bitmap is
        // read back from the GPU in the posting task (tens of milliseconds for the Settings swatches).
        resize: (metrics, atlas) =>
          post(
            { type: 'resize', id, metrics, atlas: atlas as ImageBitmap | undefined },
            atlas instanceof ImageBitmap ? [atlas] : undefined,
          ),
        look: (l) => post({ type: 'look', id, look: l }),
        pointer: (pt) => post({ type: 'pointer', id, pointer: pt }),
        rest: (r) => post({ type: 'rest', id, rest: r }),
        state: (animate, running) => post({ type: 'state', id, animate, running }),
        pressure: (ms) => post({ type: 'pressure', id, ms }),
        texture: (t) => post({ type: 'texture', id, texture: t }),
        dispose: () => {
          post({ type: 'dispose', id })
          replies.delete(id)
          releaseWorker()
        },
      }
    } else {
      const engine = FieldEngine.create(el, texRef.current, live.current, {
        frame: onFrame,
        quality: onQuality,
      })
      if (!engine) {
        el.remove()
        return
      }
      host.dataset['thread'] = 'main'
      p = {
        resize: (m, a) => engine.resize(m, a),
        look: (l) => engine.setLook(l),
        pointer: (pt) => engine.setPointer(pt),
        rest: (r) => engine.setRest(r),
        state: (a, r) => engine.setState(a, r),
        pressure: (ms) => engine.setPressure(ms),
        texture: (t) => engine.setTexture(t),
        dispose: () => engine.dispose(),
      }
    }
    port.current = p
    sent.current = { tex: texRef.current }

    // ── size: the canvas element is sized to whole cells, so the grid overlay lines up ──
    let rect = host.getBoundingClientRect()
    let metrics: Metrics = { width: 0, height: 0, dpr: 1, cell: cellRef.current }
    let atlasKey = ''
    let layoutKey = ''
    // A declaration, so the quality handler above can call it.
    function resize() {
      if (!host) return
      rect = host.getBoundingClientRect()
      // Under an interface zoom (CSS zoom on the root) the rect is in zoomed pixels while the
      // canvas's own size is zoomed again: size it in layout pixels, draw at zoom × dpr.
      const z = (host as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
      const width = rect.width / z
      const height = rect.height / z
      const dpr = (window.devicePixelRatio || 1) * z
      // Lower quality levels draw coarser cells.
      const c = Math.round(cellRef.current * QUALITY_CELL[quality]!)
      const t = texRef.current
      if (
        t === layoutKey &&
        width === metrics.width &&
        height === metrics.height &&
        dpr === metrics.dpr &&
        c === metrics.cell
      )
        return
      layoutKey = t
      metrics = { width, height, dpr, cell: c }
      const L = fieldLayout(t, false, width, height, dpr, c)
      el.style.width = `${L.cssW}px`
      el.style.height = `${L.cssH}px`
      host.style.setProperty('--cell', `${L.cell}px`)
      p.resize(metrics)
      const A = L.atlas
      if (!A) return
      const k = `${A.gw}x${A.gh}@${A.dpr}/${A.font}`
      if (k === atlasKey) return
      atlasKey = k
      void glyphAtlas(A.gw, A.gh, A.dpr, A.font).then(async (canvas) => {
        if (disposed || atlasKey !== k) return
        // A worker takes its own bitmap (a canvas element cannot cross); the main thread draws from the canvas.
        const atlas = w
          ? typeof createImageBitmap === 'function'
            ? await createImageBitmap(canvas).catch(() => null)
            : null
          : canvas
        if (atlas && !disposed && atlasKey === k) p.resize(metrics, atlas)
      })
    }
    relayout.current = resize
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(host)

    // ── when it may run ──
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let visible = true
    let parked = false
    let parkTimer = 0
    let running: boolean | null = null
    let moving: boolean | null = null
    let unwatch: (() => void) | null = null
    const sync = () => {
      const next = fieldRuns({
        visible,
        hidden: document.hidden,
        parked,
        inert: !!host.closest('[inert]'),
      })
      const animate = animRef.current && !reduced.matches
      if (next === running && animate === moving) return
      running = next
      moving = animate
      p.state(animate, next)
      // Main-thread load only matters (and is only watched) while the field is moving.
      if (next && animate && !unwatch) unwatch = watchLoad((ms) => p.pressure(ms))
      else if (!(next && animate) && unwatch) {
        unwatch()
        unwatch = null
      }
    }
    syncRef.current = sync
    sync()
    reduced.addEventListener('change', sync)

    const io = new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting ?? true
      sync()
    })
    io.observe(host)
    // A page tab in the background and the dashboard under the wide panel are inert: hold still.
    const page = host.closest('.nd-main') ?? host.parentElement
    const mo = page ? new MutationObserver(sync) : null
    mo?.observe(page!, { attributes: true, attributeFilter: ['inert'], subtree: true })
    // Focus moving into the panel browser (a <webview>) blurs the page, but the app is still in use.
    const inApp = () => document.activeElement?.tagName === 'WEBVIEW'
    const onBlur = () => {
      clearTimeout(parkTimer)
      parkTimer = window.setTimeout(() => {
        if (inApp()) return
        parked = true
        sync()
      }, PARK_AFTER_BLUR)
    }
    const onFocus = () => {
      clearTimeout(parkTimer)
      parked = false
      sync()
    }
    window.addEventListener('blur', onBlur)
    // Opened without focus (a background window): hold still until it is focused.
    if (!document.hasFocus()) onBlur()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', sync)

    // The vanishing point follows the pointer by a few percent (eased inside the field).
    let aim: [number, number] | null = null
    let lastSent = 0
    let pending = 0
    const flush = () => {
      pending = 0
      lastSent = performance.now()
      p.pointer(aim)
    }
    const onPointer = (e: PointerEvent) => {
      if (!pointerRef.current || !moving || !running || !rect.width || !rect.height) return
      const x = (e.clientX - rect.left) / rect.width - 0.5
      const y = (e.clientY - rect.top) / rect.height - 0.5
      aim = [x < -0.5 ? -0.5 : x > 0.5 ? 0.5 : x, y < -0.5 ? -0.5 : y > 0.5 ? 0.5 : y]
      if (pending) return
      const wait = POINTER_MS - (performance.now() - lastSent)
      if (wait <= 0) flush()
      else pending = window.setTimeout(flush, wait)
    }
    // Listening costs nothing until the pointer moves; the handler checks whether the field follows.
    window.addEventListener('pointermove', onPointer, { passive: true })
    // The pointer left the window: its light fades out.
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget || !aim) return
      aim = null
      clearTimeout(pending)
      pending = 0
      p.pointer(null)
    }
    window.addEventListener('pointerout', onOut, { passive: true })

    // Rest: left alone, the field eases to a still frame and stops drawing.
    const leaveRest = joinRest((r) => p.rest(r))

    return () => {
      disposed = true
      unwatch?.()
      p.dispose()
      port.current = null
      syncRef.current = () => {}
      clearTimeout(parkTimer)
      clearTimeout(pending)
      ro.disconnect()
      io.disconnect()
      mo?.disconnect()
      reduced.removeEventListener('change', sync)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pointermove', onPointer)
      window.removeEventListener('pointerout', onOut)
      leaveRest()
      relayout.current = () => {}
      el.remove()
    }
  }, [gen])

  // Texture first, then the layout for it (effects run in this order).
  useEffect(() => {
    if (!port.current || sent.current.tex === tex) return
    sent.current.tex = tex
    port.current.texture(tex)
  }, [tex])

  useEffect(() => {
    relayout.current()
  }, [tex, cell])

  useEffect(() => {
    syncRef.current()
  }, [animate])

  useEffect(() => {
    if (!pointer) port.current?.pointer(null)
  }, [pointer])

  useEffect(() => {
    port.current?.look(live.current)
  }, [
    variant,
    palette,
    focus[0],
    focus[1],
    gain,
    speed,
    seed,
    full,
    spot?.[0],
    spot?.[1],
    spot?.[2],
    angle,
    hue,
    sat,
    pointer,
    ground,
  ])

  const style = { '--cell': `${cell}px`, '--dither-opacity': opacity } as CSSProperties
  return (
    <div
      ref={wrap}
      className={`yl-backdrop ${grid && tex === 'dither' ? 'yl-backdrop--grid' : ''} ${className ?? ''}`}
      data-texture={tex}
      data-ready={ready}
      style={style}
      aria-hidden
    />
  )
}
