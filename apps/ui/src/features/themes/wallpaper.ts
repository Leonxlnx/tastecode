/**
 * The page's side of a wallpaper program: one worker for one program, ended when it is done with,
 * when it says it stopped, or when it says nothing for too long. What was stopped is not started
 * again until its theme changes, and a program the app went down with twice is not either.
 */
import type { Theme, ThemeLook, ThemeProblem } from '@harness/contracts'
import { deriveTheme, fragmentShader, parseColour, type ProgramFault } from '@harness/themes'
import { themePicture } from './store'
import type { WallpaperCommand } from './wallpaper.worker'
import WallpaperWorker from './wallpaper.worker?worker&inline'
import type { Colour3, WallpaperReply, WallpaperScene, WallpaperStop } from './wallpaper-engine'

/** No word from the worker for this long means it hangs. */
const START_SILENCE_MS = 15_000
const RUN_SILENCE_MS = 8_000
const TRIAL_KEY = 'yolren.theme.trial'
const TRIALS = 2

const WORDS: Record<WallpaperStop, string> = {
  build: 'The wallpaper program does not build.',
  slow: 'The wallpaper takes too long to draw on this computer, so it was stopped.',
  lost: 'The graphics card gave up on the wallpaper, so it was stopped.',
  none: 'This computer cannot draw a wallpaper program.',
}

/** Why a program was stopped, by theme, version and look; it stays stopped for this run. */
const stopped = new Map<string, readonly ThemeProblem[]>()
const keyOf = (theme: Theme, look: ThemeLook) => `${theme.id} ${theme.version} ${look}`

/** What is said where no program can be drawn at all. */
export const noWallpapers = (file: string) => problemsOf(file, 'none')

export const stoppedBefore = (theme: Theme, look: ThemeLook) => stopped.get(keyOf(theme, look))

const problemsOf = (
  file: string,
  why: WallpaperStop,
  faults: readonly ProgramFault[] = [],
): ThemeProblem[] =>
  why === 'build' && faults.length > 0
    ? faults.map(({ line, reason }) => ({
        file,
        ...(line === undefined ? {} : { key: `line ${line}` }),
        reason,
        kind: 'error',
      }))
    : [{ file, reason: WORDS[why], kind: 'error' }]

// ── a program that takes the app down ──

type Trial = { key: string; count: number }
const trial = (): Trial | undefined => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(TRIAL_KEY) ?? 'null')
    return typeof value === 'object' && value !== null && 'key' in value && 'count' in value
      ? { key: String(value.key), count: Number(value.count) }
      : undefined
  } catch {
    return undefined
  }
}
const keepTrial = (value: Trial | undefined) => {
  try {
    if (value) localStorage.setItem(TRIAL_KEY, JSON.stringify(value))
    else localStorage.removeItem(TRIAL_KEY)
  } catch {
    // Then only this run remembers.
  }
}

const colour3 = (text: string): Colour3 => {
  const { r, g, b } = parseColour(text) ?? { r: 0, g: 0, b: 0 }
  return [r, g, b]
}

/** The theme's part of a scene: its colours as they are drawn, corrected ones included. */
export function sceneColours(theme: Theme, look: ThemeLook): WallpaperScene['colours'] {
  const { colours } = deriveTheme(look, theme.sides[look]!)
  return {
    base: colour3(colours.base),
    text: colour3(colours.text),
    accent: colour3(colours.accent),
    card: colour3(colours.card),
  }
}

export type WallpaperRun = {
  scene(scene: Partial<WallpaperScene>): void
  run(run: boolean): void
  step(seconds: number | null): void
  end(): void
}

export function runWallpaper(options: {
  theme: Theme
  look: ThemeLook
  canvas: OffscreenCanvas
  scene: WallpaperScene
  run: boolean
  trial?: boolean
  /** Every frame as a picture, from this time on, instead of on the canvas. Whoever takes one closes it. */
  hand?: { at: number; onFrame: (picture: ImageBitmap, at: number) => void }
  onReady: (still: boolean) => void
  onStopped: (problems: readonly ThemeProblem[]) => void
}): WallpaperRun {
  const { theme, look } = options
  const wallpaper = theme.sides[look]?.wallpaper
  const key = keyOf(theme, look)
  let worker: Worker | undefined
  let ended = false
  let ready = false
  let running = options.run
  let silence: ReturnType<typeof setTimeout> | undefined
  /** What was asked before the worker was there. */
  let scene = options.scene

  const end = () => {
    ended = true
    clearTimeout(silence)
    worker?.terminate()
    worker = undefined
  }
  const stop = (problems: readonly ThemeProblem[]) => {
    if (ended) return
    end()
    keepTrial(undefined)
    stopped.set(key, problems)
    options.onStopped(problems)
  }
  const file = wallpaper?.kind === 'program' ? wallpaper.program : ''
  const listen = () => {
    clearTimeout(silence)
    // Holding still, or hidden (its timers sleep then), it has nothing to say.
    if (ended || (ready && !running) || document.hidden) return
    silence = setTimeout(
      () => {
        // The computer may have slept: the worker gets a moment to say something first.
        if (!document.hidden) silence = setTimeout(() => stop(problemsOf(file, 'slow')), 4_000)
      },
      ready ? RUN_SILENCE_MS : START_SILENCE_MS,
    )
  }
  const post = (command: WallpaperCommand, transfer: Transferable[] = []) =>
    worker?.postMessage(command, transfer)

  const begin = async () => {
    if (wallpaper?.kind !== 'program') return
    const before = trial()
    if (before?.key === key && before.count >= TRIALS)
      return stop([
        {
          file,
          reason:
            'The app closed twice while this wallpaper started, so it is not drawn. Edit it to try again.',
          kind: 'error',
        },
      ])
    const picture = wallpaper.picture
      ? await themePicture(theme.id, wallpaper.picture)
          .then((blob) => createImageBitmap(blob, { imageOrientation: 'from-image' }))
          .catch(() => undefined)
      : undefined
    if (ended) return picture?.close()
    keepTrial({ key, count: before?.key === key ? before.count + 1 : 1 })
    worker = new WallpaperWorker()
    worker.onerror = () => stop(problemsOf(file, 'none'))
    worker.onmessage = ({ data }: MessageEvent<WallpaperReply>) => {
      if (ended) return data.type === 'frame' ? data.picture.close() : undefined
      if (data.type === 'frame') return options.hand?.onFrame(data.picture, data.at)
      if (data.type === 'stopped') return stop(problemsOf(file, data.why, data.faults))
      if (data.type === 'ready') {
        ready = true
        keepTrial(undefined)
        options.onReady(data.still)
      }
      listen()
    }
    post(
      {
        type: 'start',
        canvas: options.canvas,
        shader: fragmentShader(theme.programs[file] ?? '', wallpaper.sliders),
        scene,
        picture,
        run: running,
        trial: options.trial,
        ...(options.hand ? { hand: true, at: options.hand.at } : {}),
      },
      [options.canvas, ...(picture ? [picture] : [])],
    )
    listen()
  }
  // Without a thread to draw it in there is no picture, and whoever waits for one hears so.
  begin().catch(() => stop(problemsOf(file, 'none')))

  return {
    scene(next) {
      scene = { ...scene, ...next }
      post({ type: 'scene', scene: next })
    },
    run(next) {
      if (next === running) return
      running = next
      post({ type: 'run', run: next })
      listen()
    },
    step: (seconds) => post({ type: 'step', seconds }),
    end() {
      // Taken away in the middle of its start is no fault of the program.
      if (!ended && !ready) keepTrial(undefined)
      end()
    },
  }
}

/**
 * Whether a theme's program can be drawn here, without showing it: what an agent that wrote one is
 * told, and an editor before it saves. Empty when it can, or when there is none.
 */
export function tryWallpaper(theme: Theme, look: ThemeLook): Promise<readonly ThemeProblem[]> {
  const before = stoppedBefore(theme, look)
  if (before) return Promise.resolve(before)
  if (theme.sides[look]?.wallpaper?.kind !== 'program') return Promise.resolve([])
  if (typeof OffscreenCanvas !== 'function') return Promise.resolve([])
  return new Promise((resolve) => {
    const run = runWallpaper({
      theme,
      look,
      canvas: new OffscreenCanvas(16, 16),
      scene: {
        width: innerWidth,
        height: innerHeight,
        density: 1,
        dark: look === 'dark',
        colours: sceneColours(theme, look),
        sliders: startValues(theme, look),
        pointer: null,
      },
      run: false,
      trial: true,
      onReady: () => {
        run.end()
        resolve([])
      },
      onStopped: resolve,
    })
  })
}

/** Where a program's sliders stand in the theme itself. */
export function startValues(theme: Theme, look: ThemeLook): Record<string, number> {
  const wallpaper = theme.sides[look]?.wallpaper
  return wallpaper?.kind === 'program'
    ? Object.fromEntries(wallpaper.sliders.map(({ name, value }) => [name, value]))
    : {}
}
