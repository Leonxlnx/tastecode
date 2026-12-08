/**
 * The running marks' shapes (icons.tsx's RunningIcon, drawn by running.worker.ts): what each
 * kind's dots are and how they move, in a 16px box with its centre at 8, 8. Kept apart from
 * both so the worker takes in no React.
 *
 * loop: a comet going round a figure of eight. chase: dots chasing round a ring, their tail
 * bunching and stretching. knot: a comet tracing three petals. helix: two strands of dots
 * twisting round each other. grid: three rows of three, a wave crossing them corner to
 * corner.
 */
export type RunningKind = 'loop' | 'chase' | 'knot' | 'helix' | 'grid'

/** The loop's figure of eight: a point swinging once across while it swings twice up and
    down (x = a sin t, y = b sin 2t). */
export const LOOP = { a: 6, b: 2.9 }
/** The knot's three petals: a point going round once while it reaches out and back three
    times (r from `far` to `near`). */
export const KNOT = { far: 6.2, near: 1.5 }

/** How long a turn takes (ms, at pace 1), and for a comet its bead's size, how much smaller
    each dot of its tail is, and how far behind (ms). */
export const TURN: Record<RunningKind, number> = {
  loop: 1800,
  chase: 1300,
  knot: 2500,
  helix: 1600,
  grid: 1500,
}
export const COMET = {
  loop: { head: 2.8, thin: 0.19, gap: 60 },
  chase: { head: 3, thin: 0.2, gap: 46 },
  knot: { head: 2.7, thin: 0.18, gap: 62 },
}

/** The faint curve a comet rides (a path in the 16px box), for the loop and the knot. */
const curve = (at: (t: number) => [number, number]) =>
  `M${Array.from({ length: 72 }, (_, i) => {
    const [x, y] = at((i / 72) * 2 * Math.PI)
    return `${(8 + x).toFixed(2)} ${(8 + y).toFixed(2)}`
  }).join('L')}Z`
export const LOOP_PATH = curve((t) => [LOOP.a * Math.sin(t), LOOP.b * Math.sin(2 * t)])
export const KNOT_PATH = curve((t) => {
  const r = (KNOT.far + KNOT.near) / 2 + ((KNOT.far - KNOT.near) / 2) * Math.cos(3 * t)
  // From the top, as the dots start.
  return [r * Math.cos(t - Math.PI / 2), r * Math.sin(t - Math.PI / 2)]
})
