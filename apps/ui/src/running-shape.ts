export type RunningKind = 'loop' | 'chase' | 'knot' | 'helix' | 'grid'

export const LOOP = { a: 6, b: 2.9 }
export const KNOT = { far: 6.2, near: 1.5 }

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

const curve = (at: (t: number) => [number, number]) =>
  `M${Array.from({ length: 72 }, (_, i) => {
    const [x, y] = at((i / 72) * 2 * Math.PI)
    return `${(8 + x).toFixed(2)} ${(8 + y).toFixed(2)}`
  }).join('L')}Z`
export const LOOP_PATH = curve((t) => [LOOP.a * Math.sin(t), LOOP.b * Math.sin(2 * t)])
export const KNOT_PATH = curve((t) => {
  const r = (KNOT.far + KNOT.near) / 2 + ((KNOT.far - KNOT.near) / 2) * Math.cos(3 * t)
  return [r * Math.cos(t - Math.PI / 2), r * Math.sin(t - Math.PI / 2)]
})
