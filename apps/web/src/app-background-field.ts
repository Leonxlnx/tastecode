/*
 * The window's own backdrop while Window background › Style is None: a calm,
 * colourful dither field low in the window, behind the sidebar and the panes.
 *
 * Ported from Sable (src/art/field.ts): the tileable value-noise tables, the
 * 8x8 Bayer matrix, the "streaks" pattern (long soft bands of light along a
 * diagonal under a broad drifting light), the four-stop ember ramp with its
 * second hue where the light pools, and the rule that a cell's brightness is
 * quantized, not each channel, so a cell keeps its hue at every level. The
 * rest is cut down to what a backdrop behind panes needs: one pattern, one
 * palette, no beats, no pointer light, no picture.
 *
 * Cost. One buffer pixel per dither cell (at most MAX_CELLS), scaled up with
 * hard edges; the pattern is worked out on every other cell and interpolated.
 * One repeating timer draws about FIELD_FPS times a second, and only while
 * the window is focused and visible, motion is allowed, and someone touched
 * the app in the last REST_AFTER_MS (Sable's rest rule): otherwise there is
 * no timer and no frame, and the canvas keeps its last picture. Nothing here
 * listens to the store, so a streamed delta never reaches it.
 */

/** A cell's edge in CSS pixels before the cap on cells widens it. */
export const FIELD_CELL = 6
/** Sable's cap for a full stage: a larger window gets larger cells, not more of them. */
export const MAX_CELLS = 44000
export const FIELD_FPS = 15
/** With no input for this long the field stops drawing until the next input. */
export const REST_AFTER_MS = 20_000
/** Dither steps of a cell's light. */
export const FIELD_LEVELS = 5
const FRAME_MS = 1000 / FIELD_FPS
const MAX_STEP_MS = 120
/** How fast the pattern's clock runs against the wall clock (Sable's default speed, 30 of 100). */
const PACE = 0.3
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'
const REST_INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const

// ---------- layout ----------

export type FieldLayout = { cell: number; cols: number; rows: number }

/** Columns and rows of cells for a surface, the cell widened until they fit the cap. */
export function fieldLayout(
  width: number,
  height: number,
  cell = FIELD_CELL,
  cap = MAX_CELLS,
): FieldLayout {
  let edge = Math.max(1, cell)
  let cols = Math.max(2, Math.ceil(width / edge))
  let rows = Math.max(2, Math.ceil(height / edge))
  while (cols * rows > cap && edge < 24) {
    edge += 1
    cols = Math.max(2, Math.ceil(width / edge))
    rows = Math.max(2, Math.ceil(height / edge))
  }
  return { cell: edge, cols, rows }
}

// ---------- noise and dither tables (Sable field.ts) ----------

const N = 256
const MASK = N - 1

function buildNoise(seed: number): Float32Array {
  // Tileable value-noise fbm: each octave is a wrapped lattice, so the table repeats seamlessly.
  let state = seed >>> 0
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  const out = new Float32Array(N * N)
  let amp = 0.5
  let total = 0
  for (let period = 4; period <= 64; period *= 2) {
    const lattice = new Float32Array(period * period)
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
    const scale = period / N
    for (let y = 0; y < N; y++) {
      const fy = y * scale
      const y0 = Math.floor(fy)
      const ty = fy - y0
      const sy = ty * ty * (3 - 2 * ty)
      const ya = (y0 % period) * period
      const yb = ((y0 + 1) % period) * period
      for (let x = 0; x < N; x++) {
        const fx = x * scale
        const x0 = Math.floor(fx)
        const tx = fx - x0
        const sx = tx * tx * (3 - 2 * tx)
        const xa = x0 % period
        const xb = (x0 + 1) % period
        const top = lattice[ya + xa]! + (lattice[ya + xb]! - lattice[ya + xa]!) * sx
        const bottom = lattice[yb + xa]! + (lattice[yb + xb]! - lattice[yb + xa]!) * sx
        out[y * N + x]! += (top + (bottom - top) * sy) * amp
      }
    }
    total += amp
    amp *= 0.5
  }
  for (let i = 0; i < out.length; i++) out[i]! /= total
  return out
}

let tables: [Float32Array, Float32Array] | undefined

function noiseTables(): [Float32Array, Float32Array] {
  return (tables ??= [buildNoise(7), buildNoise(1913)])
}

/** Bilinear sample; one unit of (x, y) spans the whole table. */
function sample(table: Float32Array, x: number, y: number): number {
  const fx = x * N
  const fy = y * N
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = fx - x0
  const ty = fy - y0
  const xa = x0 & MASK
  const xb = (x0 + 1) & MASK
  const ya = (y0 & MASK) * N
  const yb = ((y0 + 1) & MASK) * N
  const top = table[ya + xa]! + (table[ya + xb]! - table[ya + xa]!) * tx
  const bottom = table[yb + xa]! + (table[yb + xb]! - table[yb + xa]!) * tx
  return top + (bottom - top) * ty
}

/** The 8x8 ordered-dither thresholds, -0.5 to 0.5; the finest bit weighs most. */
export const BAYER: Float32Array = (() => {
  const matrix = new Float32Array(64)
  const b2 = [0, 2, 3, 1]
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      let value = 0
      for (let bit = 0; bit < 3; bit++) {
        const xx = (x >> bit) & 1
        const yy = (y >> bit) & 1
        value += b2[yy * 2 + xx]! / 4 ** (bit + 1)
      }
      matrix[y * 8 + x] = value - 0.5
    }
  return matrix
})()

const sstep = (a: number, b: number, x: number): number => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a)
  return t * t * (3 - 2 * t)
}

// ---------- the pattern ----------

const STREAK_COS = Math.cos((35 * Math.PI) / 180)
const STREAK_SIN = Math.sin((35 * Math.PI) / 180)
/** Where the light is strongest across the window (Sable's default focus, 0.62 from the left). */
const FOCUS_X = 0.62
/**
 * How far up the window the light reaches, from its lower edge (0 to 1): a
 * low band under a chat, so its text stands on ink, and most of the window
 * behind the empty new-chat page (Sable: the session's band and home's rise).
 */
export const FIELD_RISE = { chat: 0.38, home: 0.7 } as const
export type FieldSurface = keyof typeof FIELD_RISE
/** The brightest a cell gets: under the last dither step, so no patch is ever solid. */
const LIGHT_CAP = 0.78

/** Scratch for one evaluated point: the light (0 and up) and how far it sits in a pool of the second hue. */
const point = new Float32Array(2)

/**
 * The field's light at (x, y): x runs 0 to `aspect`, y 0 (top) to 1 (bottom).
 * Sable's streaks under a light that rises from the window's lower edge.
 */
function streaks(
  x: number,
  y: number,
  aspect: number,
  t: number,
  gain: number,
  rise: number,
): void {
  const [A, B] = noiseTables()
  // How much of the light the window's height lets up: nothing above the rise.
  const up = 1 - y
  const across = Math.abs(x / aspect - FOCUS_X)
  const foot = 1 - sstep(0, rise * (1 - 0.42 * across), up)
  if (foot <= 0.004) {
    point[0] = 0
    point[1] = 0
    return
  }
  const a = x * STREAK_COS - y * STREAK_SIN
  const c = x * STREAK_SIN + y * STREAK_COS
  const drift = t * 0.011
  const n1 = sample(A, a * 0.045 + drift, c * 0.42)
  const n2 = sample(B, a * 0.085 + drift * 1.7, c * 1.25 + 0.37)
  const n3 = sample(A, a * 0.16 - drift * 0.6 + 0.5, c * 2.2)
  const bands = n1 * 0.6 + n2 * 0.42 + n3 * 0.16
  const lit = sstep(0.38, 0.76, bands)
  const pool = sample(B, x * 0.16 + t * 0.0016, y * 0.16 - t * 0.0012)
  const light = lit * (0.42 + 0.68 * sstep(0.25, 0.75, pool)) * foot * Math.sqrt(foot) * gain
  point[0] = light > LIGHT_CAP ? LIGHT_CAP : light
  point[1] = pool
}

// ---------- colour ----------

type Rgb = readonly [number, number, number]

/** Sable's ember ramp above the ink: body, light, hot (the shadow stop is the ground itself). */
const EMBER: readonly [Rgb, Rgb, Rgb] = [
  [0x7a, 0x26, 0x08],
  [0xf2, 0x70, 0x2e],
  [0xff, 0xe2, 0xbc],
]
/** How far up the ramp a cell in a pool takes its hue from (Sable: 84 of 255). */
const HUE2_STEP = 84 / 255
const RAMP_STEPS = 64

/**
 * The ramp as hues: for each step, the colour with its brightest channel at
 * 255. A cell's own brightness is its alpha, so the ground under it can be
 * anything: ink, paper or the OS material.
 */
const RAMP: Uint8ClampedArray = (() => {
  const out = new Uint8ClampedArray((RAMP_STEPS + 1) * 3)
  for (let i = 0; i <= RAMP_STEPS; i++) {
    const t = (i / RAMP_STEPS) * 2
    const from = EMBER[Math.min(1, Math.floor(t))]!
    const to = EMBER[Math.min(2, Math.floor(t) + 1)]!
    const k = Math.min(1, t - Math.min(1, Math.floor(t)))
    const r = from[0] + (to[0] - from[0]) * k
    const g = from[1] + (to[1] - from[1]) * k
    const b = from[2] + (to[2] - from[2]) * k
    const top = Math.max(r, g, b, 1)
    out[i * 3] = (r / top) * 255
    out[i * 3 + 1] = (g / top) * 255
    out[i * 3 + 2] = (b / top) * 255
  }
  return out
})()

/**
 * A cell's dither step (0 to FIELD_LEVELS) for its light `value` (0 to 1) at
 * column `x`, row `y` of the cell grid. Pure, so tests can read the rule.
 */
export function ditherStep(value: number, x: number, y: number, levels = FIELD_LEVELS): number {
  const scaled = Math.min(1, Math.max(0, value)) * levels
  const step = Math.floor(scaled + BAYER[(y & 7) * 8 + (x & 7)]! + 0.5)
  return step < 0 ? 0 : step > levels ? levels : step
}

export type FieldLook = {
  /** How much light the pattern carries; cells thin out as it falls. */
  gain: number
  /** The alpha of a cell at its brightest step. */
  opacity: number
  /** How far up the window the light reaches (see FIELD_RISE). */
  rise: number
  /** The reading column to keep clear, or undefined for none (see FieldColumn). */
  column?: FieldColumn | undefined
  /**
   * Where the light ends, as a share of the canvas's width: the stage's right
   * edge. Past it lie the gutter and the workspace pane, which is opaque; at
   * full strength in that gutter the field would be a stripe of colour.
   * Undefined: the whole width.
   */
  end?: number | undefined
  /**
   * Where the stage begins, as a share of the canvas's width, and how much of
   * the light the sidebar before it keeps. Over the OS material the sidebar's
   * pane is thinner than the stage's, so the same light would read stronger
   * beside the stage than in it; it is held back there (SIDE_GAIN_TRANSLUCENT).
   */
  start?: number | undefined
  sideGain?: number | undefined
}

/**
 * The sidebar's share of the light in a translucent window: its pane passes
 * 44% and the stage's 18% (app-background.css), so 0.2 leaves the sidebar no
 * stronger than the stage.
 */
export const SIDE_GAIN_TRANSLUCENT = 0.2
/**
 * How much stronger each cell is drawn in a translucent window, whose stage
 * passes about half of what the solid window's does (18% against 32%).
 */
export const OPACITY_TRANSLUCENT = 1.7

/**
 * A chat's reading column, as shares of the canvas's width: the field thins
 * out behind it, so the text stands on ink and the light lies beside it
 * (Sable's Look.column). `depth` is how much of the light the column takes
 * away at its middle.
 */
export type FieldColumn = { center: number; half: number; feather: number; depth: number }

/** How much of the light a chat's column takes away; the new-chat page keeps it all. */
export const COLUMN_DEPTH = 0.8
/** How far past the column's edge the light comes back, as a share of the column's half width. */
export const COLUMN_FEATHER = 0.45

/** The share of the light left at `x` (0 to 1 across the canvas) beside or behind `column`. */
export function columnGain(x: number, column: FieldColumn | undefined): number {
  if (!column || column.depth <= 0) return 1
  const away = Math.abs(x - column.center)
  return 1 - column.depth * (1 - sstep(column.half, column.half + column.feather, away))
}

/**
 * The canvas holds the field at full strength; app-background.css fades it per
 * theme and per mode (ink, paper, the OS material) with the canvas's opacity.
 */
export const FIELD_LOOK: Omit<FieldLook, 'rise'> = { gain: 0.95, opacity: 1 }

/**
 * One frame into `data` (RGBA, cols x rows): the pattern on every other cell,
 * interpolated between, then dithered. Returns false when the buffers do not
 * match the layout.
 */
export function drawField(
  data: Uint8ClampedArray,
  cols: number,
  rows: number,
  seconds: number,
  look: FieldLook,
  scratch: FieldScratch,
): boolean {
  if (data.length !== cols * rows * 4) return false
  const aspect = cols / rows
  const cw = (cols >> 1) + 2
  const ch = (rows >> 1) + 2
  if (scratch.light.length < cw * ch) {
    scratch.light = new Float32Array(cw * ch)
    scratch.pool = new Float32Array(cw * ch)
  }
  const { light, pool } = scratch
  const t = seconds * PACE
  // Rows above the rise carry no light: skip their noise.
  const firstRow = Math.max(0, Math.floor(rows * (1 - look.rise)) - 2)
  const firstCoarse = firstRow >> 1
  for (let j = firstCoarse; j < ch; j++) {
    const y = (j * 2 + 0.5) / rows
    const row = j * cw
    for (let i = 0; i < cw; i++) {
      const across = (i * 2 + 0.5) / cols
      streaks(across * aspect, y, aspect, t, look.gain, look.rise)
      const side = look.start !== undefined && across < look.start ? (look.sideGain ?? 1) : 1
      light[row + i] = point[0]! * columnGain(across, look.column) * side
      pool[row + i] = point[1]!
    }
  }
  const alphaStep = (look.opacity * 255) / FIELD_LEVELS
  const endCol =
    look.end === undefined ? cols : Math.max(0, Math.min(cols, Math.floor(look.end * cols)))
  data.fill(0, 0, firstCoarse * 2 * cols * 4)
  for (let y = firstCoarse * 2; y < rows; y++) {
    const j = y >> 1
    const fy = y & 1 ? 0.5 : 0
    const row0 = j * cw
    const row1 = row0 + cw
    const bayerRow = (y & 7) * 8
    let o = y * cols * 4
    if (endCol < cols) data.fill(0, o + endCol * 4, o + cols * 4)
    for (let x = 0; x < endCol; x++, o += 4) {
      const i = x >> 1
      let v: number
      let p: number
      if (x & 1) {
        const top = (light[row0 + i]! + light[row0 + i + 1]!) * 0.5
        v = top + ((light[row1 + i]! + light[row1 + i + 1]!) * 0.5 - top) * fy
        const poolTop = (pool[row0 + i]! + pool[row0 + i + 1]!) * 0.5
        p = poolTop + ((pool[row1 + i]! + pool[row1 + i + 1]!) * 0.5 - poolTop) * fy
      } else {
        v = light[row0 + i]! + (light[row1 + i]! - light[row0 + i]!) * fy
        p = pool[row0 + i]! + (pool[row1 + i]! - pool[row0 + i]!) * fy
      }
      if (v < 0.004) {
        data[o + 3] = 0
        continue
      }
      const step = Math.floor(v * FIELD_LEVELS + BAYER[bayerRow + (x & 7)]! + 0.5)
      if (step <= 0) {
        data[o + 3] = 0
        continue
      }
      // The second hue: a cell in a pool of the broad light takes its colour from further up the ramp.
      const lift = p <= 0.36 ? 0 : (p >= 0.7 ? 1 : sstep(0.36, 0.7, p)) * 0.8 * HUE2_STEP
      let at = Math.round((v * 0.4 + lift) * RAMP_STEPS)
      if (at > RAMP_STEPS) at = RAMP_STEPS
      const c = at * 3
      data[o] = RAMP[c]!
      data[o + 1] = RAMP[c + 1]!
      data[o + 2] = RAMP[c + 2]!
      data[o + 3] = (step > FIELD_LEVELS ? FIELD_LEVELS : step) * alphaStep
    }
  }
  return true
}

export type FieldScratch = { light: Float32Array; pool: Float32Array }

export function fieldScratch(): FieldScratch {
  return { light: new Float32Array(0), pool: new Float32Array(0) }
}

// ---------- the clock: one timer for every canvas, with rest ----------

type FieldSink = { draw: (seconds: number) => void }

const sinks = new Set<FieldSink>()
let seconds = 0
let lastFrame: number | undefined
let timer: ReturnType<typeof setInterval> | undefined
let focused = true
let lastInput = 0
let reducedMotion: MediaQueryList | undefined
let listening = false
/** Where the light reaches now, and where it is going (see setFieldSurface). */
let rise: number = FIELD_RISE.chat
let riseTarget: number = FIELD_RISE.chat
/** The share of the way the rise covers per frame: about half a second in all. */
const RISE_EASE = 0.22

function readFocus(): boolean {
  return typeof document.hasFocus === 'function' ? document.hasFocus() : true
}

/** Whether the field draws at `now`: someone is here, looking, and touched the app recently. */
export function fieldMoves(state: {
  sinks: number
  focused: boolean
  hidden: boolean
  reducedMotion: boolean
  sinceInputMs: number
}): boolean {
  return (
    state.sinks > 0 &&
    state.focused &&
    !state.hidden &&
    !state.reducedMotion &&
    state.sinceInputMs < REST_AFTER_MS
  )
}

function shouldMove(now: number): boolean {
  return fieldMoves({
    sinks: sinks.size,
    focused,
    hidden: document.visibilityState === 'hidden',
    reducedMotion: reducedMotion?.matches ?? false,
    sinceInputMs: now - lastInput,
  })
}

function stopFrames(): void {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
  lastFrame = undefined
}

function drawSink(sink: FieldSink): void {
  sink.draw(seconds)
}

function tick(): void {
  const now = performance.now()
  if (!shouldMove(now)) {
    stopFrames()
    return
  }
  if (lastFrame !== undefined) seconds += Math.min(Math.max(0, now - lastFrame), MAX_STEP_MS) / 1000
  lastFrame = now
  if (rise !== riseTarget) {
    rise += (riseTarget - rise) * RISE_EASE
    if (Math.abs(riseTarget - rise) < 0.004) rise = riseTarget
  }
  sinks.forEach(drawSink)
}

/**
 * Which page the window shows: the light rises behind the empty new-chat page
 * and sinks to a band under a chat. It eases there on the field's own frames;
 * where the field does not move (reduced motion, a window in the background)
 * it is simply there at the next frame drawn.
 */
export function setFieldSurface(surface: FieldSurface): void {
  const target = FIELD_RISE[surface]
  if (target === riseTarget) return
  riseTarget = target
  if (sinks.size === 0) {
    rise = target
    return
  }
  lastInput = performance.now()
  update()
  if (timer === undefined) {
    rise = target
    sinks.forEach(drawSink)
  }
}

function update(): void {
  if (!shouldMove(performance.now())) stopFrames()
  else if (timer === undefined) timer = setInterval(tick, FRAME_MS)
}

/** Any input wakes a resting field; while it moves this only notes the time. */
function onInput(): void {
  lastInput = performance.now()
  if (timer === undefined) update()
}

function onFocus(): void {
  focused = true
  lastInput = performance.now()
  update()
}

function onBlur(): void {
  focused = readFocus()
  update()
}

function listen(): void {
  if (listening) return
  listening = true
  reducedMotion = typeof matchMedia === 'function' ? matchMedia(REDUCED_MOTION) : undefined
  reducedMotion?.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onBlur)
  for (const type of REST_INPUTS) {
    window.addEventListener(type, onInput, { passive: true, capture: true })
  }
  focused = readFocus()
  lastInput = performance.now()
}

function unlisten(): void {
  if (!listening) return
  listening = false
  reducedMotion?.removeEventListener('change', update)
  reducedMotion = undefined
  document.removeEventListener('visibilitychange', update)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('blur', onBlur)
  for (const type of REST_INPUTS) window.removeEventListener(type, onInput, { capture: true })
}

function addSink(sink: FieldSink): () => void {
  sinks.add(sink)
  listen()
  sink.draw(seconds)
  update()
  return () => {
    if (!sinks.delete(sink)) return
    if (sinks.size > 0) return
    stopFrames()
    unlisten()
  }
}

/** Forget every canvas and the clock; tests only. */
export function resetFieldForTests(): void {
  sinks.clear()
  stopFrames()
  unlisten()
  seconds = 0
  focused = true
  lastInput = 0
  rise = FIELD_RISE.chat
  riseTarget = FIELD_RISE.chat
}

// ---------- the canvas ----------

/**
 * Draws the field into `canvas`, sized to its parent, and keeps it moving by
 * the shared clock. Returns its removal, or undefined where a 2D canvas is
 * missing.
 */
export function startFieldCanvas(canvas: HTMLCanvasElement): (() => void) | undefined {
  const context = canvas.getContext('2d')
  if (!context) return undefined
  const scratch = fieldScratch()
  const look: FieldLook = { ...FIELD_LOOK, rise }
  let image: ImageData | undefined
  let cols = 0
  let rows = 0
  /** The chat column's place in the canvas, read when the stage changes size; one object, changed in place. */
  const column: FieldColumn = { center: 0.5, half: 0, feather: 0, depth: 0 }
  /** The stage's edges as shares of the canvas's width, or undefined without a stage. */
  let end: number | undefined
  let start: number | undefined
  let stage: HTMLElement | null = null
  let watcher: ResizeObserver | undefined

  const readColumn = (): void => {
    if (!stage?.isConnected) {
      stage = document.querySelector<HTMLElement>('.stage')
      watcher?.disconnect()
      // The stage moves when the sidebar or the workspace pane does, with no window resize.
      if (stage && typeof ResizeObserver === 'function') {
        watcher = new ResizeObserver(onResize)
        watcher.observe(stage)
      }
    }
    const width = Number.parseFloat(canvas.style.width)
    if (!stage || !(width > 0)) {
      column.half = 0
      end = undefined
      start = undefined
      return
    }
    const box = stage.getBoundingClientRect()
    const measure = Number.parseFloat(getComputedStyle(stage).getPropertyValue('--chat-w'))
    const half = Math.min(Number.isFinite(measure) && measure > 0 ? measure : 780, box.width) / 2
    column.center = (box.left + box.width / 2) / width
    column.half = half / width
    column.feather = (half * COLUMN_FEATHER) / width
    end = (box.right - 1) / width
    start = box.left / width
  }

  const resize = (): void => {
    const host = canvas.parentElement
    const width = host?.clientWidth ?? 0
    const height = host?.clientHeight ?? 0
    if (width <= 0 || height <= 0) return
    const layout = fieldLayout(width, height)
    canvas.style.width = `${layout.cols * layout.cell}px`
    canvas.style.height = `${layout.rows * layout.cell}px`
    // Whole cells overhang the window's right edge; the stylesheet's clip counts from the window's.
    canvas.style.setProperty('--app-bg-field-over', `${layout.cols * layout.cell - width}px`)
    // The screen over the field (app-background.css) draws its hairlines at the cells' own pitch.
    host?.style.setProperty('--app-bg-field-cell', `${layout.cell}px`)
    if (layout.cols === cols && layout.rows === rows) return
    cols = layout.cols
    rows = layout.rows
    canvas.width = cols
    canvas.height = rows
    image = context.createImageData(cols, rows)
  }

  const sink: FieldSink = {
    draw(at) {
      if (!image) return
      // The stage may mount after the field, or be replaced: find it once it is there.
      if (!stage?.isConnected) readColumn()
      look.rise = rise
      // The column is kept clear under a chat and fills with light as the new-chat page rises.
      const chat = (FIELD_RISE.home - rise) / (FIELD_RISE.home - FIELD_RISE.chat)
      column.depth = column.half > 0 && chat > 0 ? COLUMN_DEPTH * Math.min(1, chat) : 0
      look.column = column
      look.end = end
      look.start = start
      const translucent = canvas.parentElement?.dataset['mode'] === 'transparent'
      look.sideGain = translucent ? SIDE_GAIN_TRANSLUCENT : 1
      look.opacity = translucent ? OPACITY_TRANSLUCENT : FIELD_LOOK.opacity
      if (drawField(image.data, cols, rows, at, look, scratch)) {
        context.putImageData(image, 0, 0)
      }
    },
  }
  function onResize(): void {
    resize()
    readColumn()
    sink.draw(seconds)
  }
  resize()
  readColumn()
  window.addEventListener('resize', onResize)
  const remove = addSink(sink)
  return () => {
    window.removeEventListener('resize', onResize)
    watcher?.disconnect()
    remove()
  }
}
