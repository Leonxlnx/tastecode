/**
 * Draws the running marks (icons.tsx's RunningIcon) on their canvases, in a worker of its
 * own, so the page does no work at all for them (running.ts hands each canvas over).
 *
 * They were CSS: a few dozen dots, each moved by one or two animations of transforms and
 * opacity. The compositor ran those, but the page's main thread still sampled every one
 * of them on every frame it drew for anything else, and laid out their layers again: with
 * five chats running, 74 animations, about 4ms more on every frame of every menu, glide and
 * keystroke, measured. While a text field has focus Chromium also forces a style pass at the
 * start of each frame (to place the caret for the input method), and that sampled them all
 * once more. Here they cost the page nothing, and still keep going with it blocked.
 *
 * Each canvas is drawn in memory (`willReadFrequently`) and handed over as a small picture:
 * drawn on the GPU, every dot of every frame was work on the GPU process's main thread,
 * which also draws the page (a sixth of it with five marks, idle). And they're drawn at
 * most about 60 times a second: on a 120Hz screen every canvas went over twice as often,
 * for 16px of dots.
 *
 * The motion is the CSS's, worked out the same way: each dot's place is one or two swings,
 * each an `infinite` animation of its own length and easing (alternating where it swung
 * back), started a little before or after the others (the CSS's negative delays), on one
 * clock for every mark. Pace and phase are the chat's (chats.ts' runningLook).
 */
import { bezier } from './pages/motion'
import { COMET, KNOT, LOOP, TURN, type RunningKind } from './running-shape'

export type RunningLook = { kind: RunningKind; phase: number; pace: number }

export type RunningMessage =
  | ({ type: 'add'; id: number; canvas: OffscreenCanvas; color: string } & RunningLook)
  | ({ type: 'set'; id: number; color?: string; shown?: boolean } & Partial<RunningLook>)
  | { type: 'park'; id: number }
  | { type: 'scale'; dpr: number }
  | { type: 'still'; still: boolean }

type Mark = RunningLook & {
  canvas: OffscreenCanvas
  ctx: OffscreenCanvasRenderingContext2D
  color: string
  shown: boolean
}

const marks = new Map<number, Mark>()
let dpr = 1
/** Reduced motion: each mark drawn once, still. */
let still = false
let frame = 0
/** When the marks were last drawn (the frame clock's time). */
let drawn = -Infinity

/** An easing as a table, read with a straight line between its steps (closer than a pixel's
    hundredth here, and no solving on every dot of every frame). */
function eased(x1: number, y1: number, x2: number, y2: number) {
  const solve = bezier(x1, y1, x2, y2)
  const steps = 512
  const at = Float32Array.from({ length: steps + 1 }, (_, i) => solve(i / steps))
  return (x: number) => {
    const p = Math.min(Math.max(x, 0), 1) * steps
    const i = Math.min(steps - 1, Math.floor(p))
    return at[i]! + (at[i + 1]! - at[i]!) * (p - i)
  }
}
const sine = eased(0.37, 0, 0.63, 1)
const chase = eased(0.5, 0.24, 0.5, 0.76)
const inOut = eased(0.42, 0, 0.58, 1)

/** How far through its turn an `infinite` animation `len` long is at time `t`, 0 to 1, run
    back on every other turn if it alternates. */
function through(t: number, len: number, alternate = false) {
  const n = Math.floor(t / len)
  const p = t / len - n
  return alternate && n % 2 ? 1 - p : p
}

const mix = (from: number, to: number, p: number) => from + (to - from) * p

function dot(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, r: number, a: number) {
  if (r <= 0 || a <= 0) return
  ctx.globalAlpha = Math.min(a, 1)
  ctx.beginPath()
  ctx.arc(8 + x, 8 + y, r, 0, 2 * Math.PI)
  ctx.fill()
}

function paint(mark: Mark, now: number) {
  const { ctx, kind } = mark
  ctx.setTransform(mark.canvas.width / 16, 0, 0, mark.canvas.width / 16, 0, 0)
  ctx.clearRect(0, 0, 16, 16)
  ctx.fillStyle = mark.color
  const turn = TURN[kind] * mark.pace
  if (kind === 'loop' || kind === 'chase' || kind === 'knot') {
    const { head, thin, gap } = COMET[kind]
    // A comet: the bead, then a tail of dots, each a little smaller, fainter and later
    // (drawn after it, so over it, as the later dots were).
    for (let k = 0; k < (still && kind !== 'chase' ? 1 : 9); k++) {
      const r = (head - k * thin) / 2
      const a = 1 - k * 0.1
      // Its time in its swings: started a turn and a phase before the clock, less its place
      // in the tail.
      const t = now - k * gap + turn * (1 + mark.phase)
      if (kind === 'loop') {
        if (still) dot(ctx, 0, 0, r, a)
        else {
          const x = mix(-LOOP.a, LOOP.a, sine(through(t, turn / 2, true)))
          // Twice as fast, an eighth of a turn behind.
          const y = mix(-LOOP.b, LOOP.b, sine(through(t - turn * 0.125, turn / 4, true)))
          dot(ctx, x, y, r, a)
        }
      } else if (kind === 'chase') {
        // Round a ring from the top, each turn eased a little; still, the dots fanned out.
        const turned = still ? -90 - k * 26 : -90 + 360 * chase(through(t, turn))
        const angle = (turned * Math.PI) / 180
        dot(ctx, 5.2 * Math.cos(angle), 5.2 * Math.sin(angle), r, a)
      } else {
        // Round once, evenly, while reaching out and back three times.
        const angle = still ? -Math.PI / 2 : -Math.PI / 2 + 2 * Math.PI * through(t, turn)
        const reach = still ? KNOT.far : mix(KNOT.far, KNOT.near, sine(through(t, turn / 6, true)))
        dot(ctx, reach * Math.cos(angle), reach * Math.sin(angle), r, a)
      }
    }
  } else if (kind === 'helix') {
    // Five places along it, a dot of each strand at each, half a turn apart; each place a
    // sixth of a turn behind the last. A dot swings up and down, and a quarter turn behind
    // that comes forward (larger, in full ink) and goes back. Still: the strands apart.
    for (let n = 0; n < 10; n++) {
      const c = n >> 1
      const s = n & 1
      const x = (c - 2) * 2.9
      if (still) {
        dot(ctx, x, (s * 2 - 1) * 2.2, 1.4, 1)
        continue
      }
      const t = now + turn * (c / 6 + s / 2 + 1 + mark.phase)
      const y = mix(-3.4, 3.4, sine(through(t, turn / 2, true)))
      const near = sine(through(t - turn / 4, turn / 2, true))
      dot(ctx, x, y, 1.4 * mix(0.42, 1, near), mix(0.3, 1, near))
    }
  } else {
    // Three rows of three, a swell crossing them corner to corner: a dot swells to full
    // ink a quarter of the way through its turn and is back, small and faint, by 60%,
    // each diagonal a fifth of a turn behind the last. Still: the grid whole.
    for (let n = 0; n < 9; n++) {
      const c = n % 3
      const row = Math.floor(n / 3)
      const x = (c - 1) * 4.6
      const y = (row - 1) * 4.6
      if (still) {
        dot(ctx, x, y, 1.6, 1)
        continue
      }
      const p = through(now - turn * ((c + row) * 0.2 - 1 - mark.phase), turn)
      // Eased within each step between keyframes, as CSS eases a keyframed animation.
      const swell = p < 0.25 ? inOut(p / 0.25) : p < 0.6 ? 1 - inOut((p - 0.25) / 0.35) : 0
      dot(ctx, x, y, 1.6 * mix(0.5, 1, swell), mix(0.22, 1, swell))
    }
  }
}

function draw(now: number) {
  frame = 0
  // A mark with no colour yet waits for it (the page reads it at its next frame).
  const showing = [...marks.values()].filter((mark) => mark.shown && mark.color)
  if (!showing.length) return
  // Every other frame at 120Hz, every frame at 60Hz.
  if (now - drawn >= 12) {
    drawn = now
    for (const mark of showing) paint(mark, now)
  }
  wake()
}

/** The frame loop runs while a mark shows and things move; still, each is drawn once. */
function wake() {
  if (still) {
    for (const mark of marks.values()) if (mark.shown && mark.color) paint(mark, performance.now())
    return
  }
  if (!frame) frame = requestAnimationFrame(draw)
}

function size(mark: Mark) {
  const side = Math.max(1, Math.round(16 * dpr))
  if (mark.canvas.width !== side) mark.canvas.width = mark.canvas.height = side
}

addEventListener('message', (event: MessageEvent<RunningMessage>) => {
  const said = event.data
  if (said.type === 'add') {
    const ctx = said.canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    const mark: Mark = {
      canvas: said.canvas,
      ctx,
      kind: said.kind,
      phase: said.phase,
      pace: said.pace,
      color: said.color,
      // Put away until a mark takes it (running.ts keeps canvases).
      shown: false,
    }
    size(mark)
    marks.set(said.id, mark)
  } else if (said.type === 'set') {
    const mark = marks.get(said.id)
    if (!mark) return
    if (said.kind !== undefined) mark.kind = said.kind
    if (said.phase !== undefined) mark.phase = said.phase
    if (said.pace !== undefined) mark.pace = said.pace
    if (said.color !== undefined) mark.color = said.color
    if (said.shown !== undefined) mark.shown = said.shown
  } else if (said.type === 'park') {
    // Given back: hidden, and blank for whichever mark takes it next.
    const mark = marks.get(said.id)
    if (!mark) return
    mark.shown = false
    mark.ctx.clearRect(0, 0, mark.canvas.width, mark.canvas.height)
    return
  } else if (said.type === 'scale') {
    dpr = said.dpr
    for (const mark of marks.values()) size(mark)
  } else {
    still = said.still
  }
  wake()
})
