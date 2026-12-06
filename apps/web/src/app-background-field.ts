/*
 * The stage's backdrop, as in Sable: an ember dither field in the sheet
 * itself. Behind the empty new-chat page it covers the whole stage; under a
 * chat it sinks to a band at the foot, clear of the reading column. It is
 * what Window background draws for Style None and for Effect > Dither.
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
/** Sable's cap for a pattern: a larger stage gets larger cells, not more of them. */
export const MAX_CELLS = 24000
export const FIELD_FPS = 15
/** With no input for this long the field stops drawing until the next input. */
export const REST_AFTER_MS = 20_000
/** Dither steps of a cell's light. */
export const FIELD_LEVELS = 6
/**
 * Steps on the full stage. Sable's home reads as tone with a fine grain, not
 * as a pattern of bright cells on dark ones: neighbouring cells differ by a
 * few percent. Many steps give that; the Bayer matrix is then only the grain.
 */
export const HOME_LEVELS = 32
/** The light (0 to 1) up to which the full stage keeps FIELD_LEVELS, and from which it has HOME_LEVELS. */
const FAINT_LIGHT = 0.07
const TONE_LIGHT = 0.22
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
/** Where a chat's band is strongest across the stage (Sable's default focus, 0.62 from the left). */
const FOCUS_X = 0.62
/**
 * The two pages (Sable's home field and its chat ground): behind the empty
 * new-chat page the streaks cover the whole stage, brightest toward the top
 * right with dark pockets; under a chat they sink to a band at the stage's
 * foot, so the text stands on ink. `FIELD_RISE` is how far the page is toward
 * the first (0 a chat, 1 the new-chat page); a change eases between them.
 */
export const FIELD_RISE = { chat: 0, home: 1 } as const
export type FieldSurface = keyof typeof FIELD_RISE
/**
 * The full stage's light across its width, fitted to a screenshot of Sable's
 * home (mean luminance by region: left edge 14, top 29, bottom 32, right 41
 * of 255): nothing left of `from`, full strength from `to`, `floor` of it
 * everywhere, `foot` more at the lower edge than at the upper.
 */
const HOME_SHAPE = { from: 0, to: 0.8, floor: 0.22, foot: 0.2, ease: 0.5 } as const
/** How far up the stage a chat's band reaches, from its lower edge. */
export const BAND_RISE = 0.38
/** Light past the knee is rolled off to the cap: a bright pool stays ember, never orange or cream. */
const KNEE = 0.3
const LIGHT_CAP = 0.4

/** Scratch for one evaluated point: the light (0 and up) and how far it sits in a pool of the second hue. */
const point = new Float32Array(2)

/**
 * The field's light at (x, y): x runs 0 to `aspect`, y 0 (top) to 1 (bottom).
 * Sable's streaks (field.ts `streaks`): two stretched noise layers along a
 * diagonal under a broad drifting light. `home` blends the full stage's shape
 * with the chat's band.
 */
function streaks(x: number, y: number, aspect: number, t: number, look: FieldLook): void {
  const [A, B] = noiseTables()
  const home = look.home
  let shape = 0
  if (home < 1) {
    // The band: nothing above its rise, strongest right of the middle.
    const across = Math.abs(x / aspect - FOCUS_X)
    const foot = 1 - sstep(0, BAND_RISE * (1 - 0.42 * across), 1 - y)
    shape = foot * Math.sqrt(foot) * look.gain * (1 - home)
  }
  if (home > 0) {
    // The full stage, measured against Sable's own (see HOME_SHAPE): near-black at the left
    // edge, rising across to the right, a little stronger toward the foot.
    const xn = x / aspect
    // Full strength two thirds across, easing off again toward the right edge.
    const across =
      sstep(HOME_SHAPE.from, HOME_SHAPE.to, xn) * (1 - HOME_SHAPE.ease * sstep(0.7, 1, xn))
    shape += (HOME_SHAPE.floor + across * (1 + HOME_SHAPE.foot * (y - 0.5))) * look.homeGain * home
  }
  if (shape <= 0.004) {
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
  const lit = sstep(0.22, 0.82, bands)
  const pool = sample(B, x * 0.16 + t * 0.0016, y * 0.16 - t * 0.0012)
  let light = lit * (0.5 + 0.6 * sstep(0.25, 0.75, pool)) * shape
  if (light > KNEE) light = KNEE + (LIGHT_CAP - KNEE) * (1 - Math.exp((KNEE - light) / 0.24))
  point[0] = light
  point[1] = pool
}

// ---------- colour ----------

type Rgb = readonly [number, number, number]

/** Sable's ember palette (field.ts PALETTES.ember): shadow (the sheet's ink), body, light, hot. */
const EMBER: readonly [Rgb, Rgb, Rgb, Rgb] = [
  [0x0c, 0x0c, 0x0e],
  [0x7a, 0x26, 0x08],
  [0xf2, 0x70, 0x2e],
  [0xff, 0xe2, 0xbc],
]
/** How far up its ramp a cell in a pool takes its hue from, and where that stops (Sable: 84 and 170 of 255). */
const HUE_MUTE = [0, 6, 12] as const
const HUE2_STEP = 84
const HUE2_TOP = 170

/**
 * The ramp, 256 steps, as Sable builds it (field.ts `lut`): for each step the
 * light above the ink, as a hue with its brightest channel at 255 (RAMP_HUE)
 * and that channel's own strength, 0 to 1 (RAMP_LIGHT). A cell is drawn as
 * its hue at an alpha of its dithered strength, so what lies under it can be
 * ink, paper or the OS material.
 */
const RAMP_HUE = new Uint8ClampedArray(256 * 3)
const RAMP_LIGHT = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const t = i / 255
  const a = sstep(0, 0.4, t)
  const b = sstep(0.28, 0.74, t)
  const c = sstep(0.7, 1, t)
  let top = 0
  const light = [0, 0, 0]
  for (let j = 0; j < 3; j++) {
    let v = EMBER[0][j]! + (EMBER[1][j]! - EMBER[0][j]!) * a
    v += (EMBER[2][j]! - v) * b
    v += (EMBER[3][j]! - v) * c
    light[j] = Math.max(0, v - EMBER[0][j]!)
    top = Math.max(top, light[j]!)
  }
  RAMP_LIGHT[i] = top / 255
  // Sable's cells are a muted brown, not a pure ember: measured on its home, green and blue
  // stand a little higher against red than the ramp alone gives (HUE_MUTE, of 255).
  for (let j = 0; j < 3; j++) {
    RAMP_HUE[i * 3 + j] = top > 0 ? Math.min(255, (light[j]! / top) * 255 + HUE_MUTE[j]!) : 0
  }
}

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
  /** How much light a chat's band carries; cells thin out as it falls. */
  gain: number
  /** How much light the full stage carries behind the new-chat page. */
  homeGain: number
  /** How strongly the cells are drawn: 1 as designed, down to 0 (Effect > Dither's Dim). */
  strength: number
  /** How far the page is toward the new-chat page's full stage (see FIELD_RISE). */
  home: number
  /** The reading column to keep clear, or undefined for none (see FieldColumn). */
  column?: FieldColumn | undefined
}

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

/** The field as designed; a canvas adds the page and the column. */
export const FIELD_LOOK: Pick<FieldLook, 'gain' | 'homeGain' | 'strength'> = {
  gain: 0.5,
  homeGain: 0.5,
  strength: 1,
}

/**
 * One frame into `data` (RGBA, cols x rows): the pattern on every other cell,
 * interpolated between, then dithered as Sable's renderer does it (the cell's
 * brightness is quantized, not each channel, so a cell keeps its hue at every
 * step). Returns false when the buffers do not match the layout.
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
  // Under a chat the rows above the band carry no light: skip their noise.
  const firstRow = look.home > 0 ? 0 : Math.max(0, Math.floor(rows * (1 - BAND_RISE)) - 2)
  const firstCoarse = firstRow >> 1
  for (let j = firstCoarse; j < ch; j++) {
    const y = (j * 2 + 0.5) / rows
    const row = j * cw
    for (let i = 0; i < cw; i++) {
      const across = (i * 2 + 0.5) / cols
      streaks(across * aspect, y, aspect, t, look)
      light[row + i] = point[0]! * columnGain(across, look.column)
      pool[row + i] = point[1]!
    }
  }
  // Beside a chat's column the light is faint: twice the steps there, a dim weave in place of
  // single bright cells far apart (Sable's GROUND_LEVELS).
  const full = look.home >= 0.5
  const alpha = Math.min(1, Math.max(0, look.strength)) * 255
  data.fill(0, 0, firstCoarse * 2 * cols * 4)
  for (let y = firstCoarse * 2; y < rows; y++) {
    const j = y >> 1
    const fy = y & 1 ? 0.5 : 0
    const row0 = j * cw
    const row1 = row0 + cw
    const bayerRow = (y & 7) * 8
    let o = y * cols * 4
    for (let x = 0; x < cols; x++, o += 4) {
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
      let at = v >= 1 ? 255 : (v * 255) | 0
      // The cell's brightness above the ink, in steps: Sable's `q`.
      const m = RAMP_LIGHT[at]!
      // Full stage: few steps where the light is faint, so the edge of a dark pocket breaks up
      // into dither, and many where it is strong, so a lit area is tone with a fine grain.
      const levels = full
        ? m <= FAINT_LIGHT
          ? FIELD_LEVELS
          : m >= TONE_LIGHT
            ? HOME_LEVELS
            : FIELD_LEVELS +
              ((HOME_LEVELS - FIELD_LEVELS) * (m - FAINT_LIGHT)) / (TONE_LIGHT - FAINT_LIGHT)
        : FIELD_LEVELS * 2
      let step = Math.floor(m * levels + BAYER[bayerRow + (x & 7)]! + 0.5)
      if (step <= 0) {
        data[o + 3] = 0
        continue
      }
      if (step > levels) step = levels
      // The second hue: a cell in a pool of the broad light takes its colour from further up the ramp.
      if (p > 0.36 && at < HUE2_TOP) {
        at += ((p >= 0.7 ? 1 : sstep(0.36, 0.7, p)) * 0.8 * HUE2_STEP) | 0
        if (at > HUE2_TOP) at = HUE2_TOP
      }
      const c = at * 3
      data[o] = RAMP_HUE[c]!
      data[o + 1] = RAMP_HUE[c + 1]!
      data[o + 2] = RAMP_HUE[c + 2]!
      data[o + 3] = (step * alpha) / levels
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

export type FieldCanvasOptions = {
  /**
   * How strongly the cells are drawn, 1 by default: Window background >
   * Effect > Dither passes its Dim here (1 up to the default Dim, 0 at the most).
   */
  strength?: number | undefined
  /**
   * The stage width a smaller canvas stands for (the Settings miniature): the
   * cells shrink with it.
   */
  windowWidth?: number | undefined
}

/**
 * Draws the field into `canvas`, sized to its parent (the stage, as in Sable:
 * the field lives in the sheet, not behind the window), and keeps it moving by
 * the shared clock. Returns its removal, or undefined where a 2D canvas is
 * missing.
 */
export function startFieldCanvas(
  canvas: HTMLCanvasElement,
  options: FieldCanvasOptions = {},
): (() => void) | undefined {
  const context = canvas.getContext('2d')
  if (!context) return undefined
  const host = canvas.parentElement
  const scratch = fieldScratch()
  /** The chat's column: the middle of the stage; one object, changed in place. */
  const column: FieldColumn = { center: 0.5, half: 0, feather: 0, depth: 0 }
  const look: FieldLook = {
    ...FIELD_LOOK,
    strength: Math.max(0, options.strength ?? 1),
    home: rise,
    column,
  }
  let image: ImageData | undefined
  let cols = 0
  let rows = 0

  const resize = (): void => {
    const width = host?.clientWidth ?? 0
    const height = host?.clientHeight ?? 0
    if (width <= 0 || height <= 0) return
    // A miniature's stage stands for a stage `windowWidth` wide: its cells shrink with it.
    const scale = options.windowWidth && options.windowWidth > 0 ? options.windowWidth / width : 1
    const layout = fieldLayout(width * scale, height * scale)
    const cell = layout.cell / scale
    canvas.style.width = `${layout.cols * cell}px`
    canvas.style.height = `${layout.rows * cell}px`
    // The screen over the field (app-background.css) draws its hairlines at the cells' own pitch.
    host?.style.setProperty('--app-bg-field-cell', `${cell}px`)
    // Read here, when the stage changes size, never per frame.
    const measure = host
      ? Number.parseFloat(getComputedStyle(host).getPropertyValue('--chat-w'))
      : Number.NaN
    const half = Math.min(Number.isFinite(measure) && measure > 0 ? measure : 780, width) / 2
    column.half = half / (layout.cols * cell)
    column.center = width / 2 / (layout.cols * cell)
    column.feather = column.half * COLUMN_FEATHER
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
      look.home = rise
      // The column is kept clear under a chat and fills with light as the new-chat page rises.
      column.depth = COLUMN_DEPTH * (1 - rise)
      if (drawField(image.data, cols, rows, at, look, scratch)) {
        context.putImageData(image, 0, 0)
      }
    },
  }
  const onResize = (): void => {
    resize()
    sink.draw(seconds)
  }
  resize()
  // The stage changes size with the window, the sidebar and the workspace pane.
  const watcher =
    host && typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : undefined
  if (host) watcher?.observe(host)
  else window.addEventListener('resize', onResize)
  const remove = addSink(sink)
  return () => {
    if (!host) window.removeEventListener('resize', onResize)
    watcher?.disconnect()
    remove()
  }
}
