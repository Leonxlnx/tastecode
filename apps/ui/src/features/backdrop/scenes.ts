import type { Look } from '../../theme'
import type { SceneId } from './config'
import type { BuildPainter } from './live'
import cloudsDark from '../../assets/backdrop/clouds-dark.webp'
import cloudsDarkSmall from '../../assets/backdrop/clouds-dark-small.webp'
import cloudsLight from '../../assets/backdrop/clouds-light.webp'
import cloudsLightSmall from '../../assets/backdrop/clouds-light-small.webp'
import dunesDark from '../../assets/backdrop/dunes-dark.webp'
import dunesDarkSmall from '../../assets/backdrop/dunes-dark-small.webp'
import dunesLight from '../../assets/backdrop/dunes-light.webp'
import dunesLightSmall from '../../assets/backdrop/dunes-light-small.webp'
import horizonDark from '../../assets/backdrop/horizon-dark.webp'
import horizonDarkSmall from '../../assets/backdrop/horizon-dark-small.webp'
import horizonLight from '../../assets/backdrop/horizon-light.webp'
import horizonLightSmall from '../../assets/backdrop/horizon-light-small.webp'
import syntaxDark from '../../assets/backdrop/syntax-dark.webp'
import syntaxDarkSmall from '../../assets/backdrop/syntax-dark-small.webp'
import syntaxLight from '../../assets/backdrop/syntax-light.webp'
import syntaxLightSmall from '../../assets/backdrop/syntax-light-small.webp'

/**
 * The pictures that come with the app (`source: 'scene'`). Here are only addresses and words: a
 * picture is fetched when it is shown, and what makes one live (scenes/) when someone is at the
 * window. A new one is a line here, its id in config.ts, its tint in backdrop.css and four files in
 * assets/backdrop.
 */

/** Fetches what a living picture needs and answers how to build it (LiveCanvas.create). */
export type LoadPainter = (look: Look) => Promise<BuildPainter>

export interface Scene {
  id: SceneId
  /** Its name in Settings. */
  name: string
  /** The whole picture, per look. */
  still: Record<Look, string>
  /** The same picture as a button in Settings. */
  small: Record<Look, string>
  /** Its own quiet tone, on the page until the picture is decoded. */
  ground: Record<Look, string>
  /**
   * The point of the picture that stays in view where a window of this shape (width over height)
   * crops it, in shares of its width and height (`object-position`).
   */
  focus: (shape: number) => readonly [number, number]
  /** Its living layer; without one the picture stands. */
  live?: LoadPainter
  /** It shows a message sent and an agent at work (cues.ts). */
  answers?: boolean
}

/** How far down the dunes are seen, by the shape of the window. */
const DUNES_UP = [
  [1.2, 0.3],
  [1.37, 0.2],
  [1.63, 0.09],
  [1.9, 0.09],
  [2.3, 0.14],
] as const

/** The value at `x` on a line through `points`; before the first and after the last it stays level. */
function along(points: readonly (readonly [number, number])[], x: number): number {
  let [fromX, fromY] = points[0]!
  for (const [toX, toY] of points) {
    if (x < toX) return x <= fromX ? fromY : fromY + ((toY - fromY) * (x - fromX)) / (toX - fromX)
    ;[fromX, fromY] = [toX, toY]
  }
  return fromY
}

export const SCENES: Record<SceneId, Scene> = {
  dunes: {
    id: 'dunes',
    name: 'Dunes',
    still: { dark: dunesDark, light: dunesLight },
    small: { dark: dunesDarkSmall, light: dunesLightSmall },
    ground: { dark: '#070c1e', light: '#b0bedf' },
    // The taller the window, the more of the sand below; a flat one keeps the sky.
    focus: (shape) => [0.5, along(DUNES_UP, shape)],
    live: (look) => import('./scenes/dunes').then(({ dunes }) => dunes(look)),
  },
  horizon: {
    id: 'horizon',
    name: 'Horizon',
    still: { dark: horizonDark, light: horizonLight },
    small: { dark: horizonDarkSmall, light: horizonLightSmall },
    ground: { dark: '#07080f', light: '#e6ebf4' },
    // Narrow windows look a little toward the sun.
    focus: (shape) => [shape >= 1.2 ? 0.6 : 0.7, 1],
    live: (look) => import('./scenes/horizon').then(({ horizon }) => horizon(look)),
  },
  clouds: {
    id: 'clouds',
    name: 'Clouds',
    still: { dark: cloudsDark, light: cloudsLight },
    small: { dark: cloudsDarkSmall, light: cloudsLightSmall },
    ground: { dark: '#141d49', light: '#c3cfea' },
    // Narrow windows look a little to the left, so that the great cloud does not stand in the middle.
    focus: (shape) => [0.42 + 0.19 * Math.min(1, Math.max(0, (shape - 1.1) / 0.3)), 0.5],
    live: (look) => import('./scenes/clouds').then(({ clouds }) => clouds(look)),
  },
  syntax: {
    id: 'syntax',
    name: 'Syntax',
    still: { dark: syntaxDark, light: syntaxLight },
    small: { dark: syntaxDarkSmall, light: syntaxLightSmall },
    ground: { dark: '#060714', light: '#e4e5f3' },
    focus: () => [0.5, 0.5],
    live: (look) => import('./scenes/syntax').then(({ syntax }) => syntax(look)),
    answers: true,
  },
}

/**
 * Settles once the picture behind `url` is there and decoded, so it can be shown without a gap; also
 * when it cannot be (then whatever shows it says so by staying empty).
 */
export async function decoded(url: string | null): Promise<void> {
  if (!url) return
  const picture = new Image()
  picture.src = url
  try {
    await picture.decode()
  } catch {
    // Missing or broken: nothing to wait for.
  }
}
