/**
 * The page's side of a wallpaper program: one worker for one program, ended when it is done with,
 * when it says it stopped, or when it says nothing for too long. What was stopped is not started
 * again until the program itself changes (another colour is no other program), and one the app went
 * down with twice is not either.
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
const TRIALS_KEY = 'yolren.wallpaper.trials'
const TRIALS = 2
/** Programs remembered as started and never drawn; more than a gallery starts at once. */
const TRIALS_KEPT = 24

const WORDS: Record<WallpaperStop, string> = {
  build: 'The wallpaper program does not build.',
  slow: 'The wallpaper takes too long to draw on this computer, so it was stopped.',
  lost: 'The graphics card gave up on the wallpaper, so it was stopped.',
  none: 'This computer cannot draw a wallpaper program.',
}

/**
 * What a look's wallpaper is drawn from: its theme, its program and its picture. Colours and
 * sliders are handed to the program that runs, so they are no part of it.
 */
export function drawnFrom(theme: Theme, look: ThemeLook): string {
  const wallpaper = theme.sides[look]?.wallpaper
  if (!wallpaper || wallpaper.kind === 'colour') return ''
  const picture = theme.pictures.find((one) => one.name === wallpaper.picture)
  const drawn = `${theme.id} ${picture?.name ?? ''} ${picture?.version ?? ''}`
  return wallpaper.kind === 'picture'
    ? drawn
    : `${drawn}\n${fragmentShader(theme.programs[wallpaper.program] ?? '', wallpaper.sliders)}`
}

/** The same, short enough to keep, and by look: a program may be slow in one of them only. */
function keyOf(theme: Theme, look: ThemeLook): string {
  const text = drawnFrom(theme, look)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1)
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return `${theme.id} ${look} ${hash.toString(36)}`
}

/** Why a program was stopped, by what it is drawn from; it stays stopped for this run. */
const stopped = new Map<string, readonly ThemeProblem[]>()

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

/** How often each was started without ever getting to a frame, over starts of the app. */
type Trials = Record<string, number>
const trials = (): Trials => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(TRIALS_KEY) ?? 'null')
    if (typeof value !== 'object' || value === null) return {}
    return Object.fromEntries(
      Object.entries(value).filter((one): one is [string, number] => Number.isFinite(one[1])),
    )
  } catch {
    return {}
  }
}
const keepTrial = (key: string, count: number) => {
  const { [key]: _before, ...rest } = trials()
  const next = Object.entries(count > 0 ? { ...rest, [key]: count } : rest).slice(-TRIALS_KEPT)
  try {
    if (next.length > 0) localStorage.setItem(TRIALS_KEY, JSON.stringify(Object.fromEntries(next)))
    else localStorage.removeItem(TRIALS_KEY)
  } catch {
    // Then only this run remembers.
  }
}
/** Counted in this run of the app already: the gallery and the page may start the same program. */
const counted = new Set<string>()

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
  /** It draws one frame and waits: this computer is too slow to let it move. */
  let holds = false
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
  /** It got as far as this without taking the app down. */
  const survived = (count = 0) => {
    counted.delete(key)
    keepTrial(key, count)
  }
  const refuse = (problems: readonly ThemeProblem[]) => {
    if (ended) return
    end()
    stopped.set(key, problems)
    options.onStopped(problems)
  }
  const stop = (problems: readonly ThemeProblem[]) => {
    if (!ended) survived()
    refuse(problems)
  }
  const file = wallpaper?.kind === 'program' ? wallpaper.program : ''
  const listen = () => {
    clearTimeout(silence)
    // Holding still, or hidden (its timers sleep then), it has nothing to say.
    if (ended || (ready && (holds || !running)) || document.hidden) return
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

  /** Starts of it that came to nothing before this one. */
  let before = 0
  const begin = async () => {
    if (wallpaper?.kind !== 'program') return
    before = (trials()[key] ?? 0) - (counted.has(key) ? 1 : 0)
    // The count stays: only an edit, which is another program, gets another try.
    if (before >= TRIALS)
      return refuse([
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
    counted.add(key)
    keepTrial(key, before + 1)
    worker = new WallpaperWorker()
    worker.onerror = () => stop(problemsOf(file, 'none'))
    worker.onmessage = ({ data }: MessageEvent<WallpaperReply>) => {
      if (ended) return data.type === 'frame' ? data.picture.close() : undefined
      if (data.type === 'frame') return options.hand?.onFrame(data.picture, data.at)
      if (data.type === 'stopped') return stop(problemsOf(file, data.why, data.faults))
      if (data.type === 'ready') {
        ready = true
        holds = data.still
        survived()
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
      if (!ended && !ready && worker) survived(before)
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
