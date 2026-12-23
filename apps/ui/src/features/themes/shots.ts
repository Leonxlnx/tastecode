/**
 * Small pictures of wallpapers for the gallery and the editor. Each program is drawn once, one
 * program at a time, and its picture kept, so a page full of themes costs one frame each and then
 * nothing. The one under the pointer moves, on from where its picture stands.
 */
import type { Theme, ThemeLook } from '@harness/contracts'
import { runWallpaper, sceneColours, stoppedBefore } from './wallpaper'
import type { WallpaperScene } from './wallpaper-engine'

export type Shot = {
  theme: Theme
  look: ThemeLook
  sliders: Readonly<Record<string, number>>
}

/** The page a small picture shows is as large as a window's: a scene drawn small is another scene. */
const PAGE = { width: 1280, height: 800, density: 1 }
/** What is kept of it, twice as sharp as the largest place that shows one. */
export const SMALL = { width: 560, height: 350 }
/** The moment a still one shows: far enough in that everything has come up. */
const MOMENT = 12
/** Pictures kept, under 1 MB each; the gallery and the editor's strip need fewer. */
const KEPT = 32
/** Several asked for at once come up together, but none waits longer than this for the others. */
const TOGETHER_MS = 900

export type Frame = { picture: ImageBitmap; at: number }

const kept = new Map<string, Frame>()
type Job = { shot: Shot; key: string; done: Set<(frame: Frame | undefined) => void> }
const jobs: Job[] = []
/** The one being drawn. */
let current: Job | undefined

/** Names a small picture: another theme, version, look or slider is another one. */
export const shotKey = ({ theme, look, sliders }: Shot) =>
  `${theme.id} ${theme.version} ${look} ${JSON.stringify(sliders)}`

const sceneOf = ({ theme, look, sliders }: Shot): WallpaperScene => ({
  ...PAGE,
  dark: look === 'dark',
  colours: sceneColours(theme, look),
  sliders,
  pointer: null,
})

function keep(key: string, frame: Frame) {
  const before = kept.get(key)
  if (before && before.picture !== frame.picture) before.picture.close()
  kept.delete(key)
  kept.set(key, frame)
  for (const [oldest, { picture }] of kept) {
    if (kept.size <= KEPT) break
    kept.delete(oldest)
    picture.close()
  }
}

/** Draws a program: one frame of it, or on and on until it is ended. */
function draw(shot: Shot, run: boolean, at: number, onFrame: (frame?: Frame) => void) {
  return runWallpaper({
    theme: shot.theme,
    look: shot.look,
    canvas: new OffscreenCanvas(1, 1),
    scene: sceneOf(shot),
    run,
    hand: { at, onFrame: (picture, now) => onFrame({ picture, at: now }) },
    onReady: () => undefined,
    onStopped: () => onFrame(),
  })
}

/** What is drawn and not shown yet, and since when the first of it waits. */
let drawn: (() => void)[] = []
let drawnAt = 0
function showDrawn() {
  const now = drawn
  drawn = []
  for (const show of now) show()
}

const smaller = (picture: ImageBitmap) =>
  createImageBitmap(picture, {
    resizeWidth: SMALL.width,
    resizeHeight: SMALL.height,
    resizeQuality: 'high',
  }).finally(() => picture.close())

function next() {
  if (current) return
  const job = jobs.shift()
  if (!job) return showDrawn()
  current = job
  // Without a frame it was stopped and has ended by itself, perhaps before `run` is there.
  const come = (frame?: Frame) => {
    if (frame) keep(job.key, frame)
    current = undefined
    if (drawn.length === 0) drawnAt = Date.now()
    // Taken back meanwhile, or pushed out by newer ones: nobody shows it.
    drawn.push(() => {
      for (const done of job.done) done(frame && kept.get(job.key))
    })
    if (Date.now() - drawnAt > TOGETHER_MS) showDrawn()
    next()
  }
  const run = draw(job.shot, false, MOMENT, (frame) => {
    if (!frame) return come()
    run.end()
    smaller(frame.picture).then(
      (picture) => come({ picture, at: frame.at }),
      () => come(),
    )
  })
}

const drawable = ({ theme, look }: Shot) =>
  theme.sides[look]?.wallpaper?.kind === 'program' &&
  typeof OffscreenCanvas === 'function' &&
  !stoppedBefore(theme, look)

/**
 * The picture of a wallpaper program: now when it is kept, else as soon as its turn comes. Nothing
 * comes for one that cannot be drawn. Answers what takes the ask back.
 */
export function askShot(shot: Shot, done: (frame: Frame | undefined) => void): () => void {
  const key = shotKey(shot)
  const have = kept.get(key)
  if (have || !drawable(shot)) {
    done(have)
    return () => undefined
  }
  let job = current?.key === key ? current : jobs.find((one) => one.key === key)
  if (!job) {
    job = { shot, key, done: new Set() }
    jobs.push(job)
  }
  const { done: waiting } = job
  waiting.add(done)
  next()
  return () => {
    waiting.delete(done)
    // Nobody waits for it any more: its turn goes to the next.
    const at = waiting.size === 0 ? jobs.findIndex((one) => one.key === key) : -1
    if (at >= 0) jobs.splice(at, 1)
  }
}

/** Lets a wallpaper move, on from its picture; ends with the frame it stopped at kept as that. */
export function moveShot(shot: Shot, onFrame: (frame: Frame) => void): () => void {
  if (!drawable(shot)) return () => undefined
  const key = shotKey(shot)
  let last: Frame | undefined
  const run = draw(shot, true, kept.get(key)?.at ?? MOMENT, (frame) => {
    if (!frame) return
    onFrame(frame)
    last?.picture.close()
    last = frame
  })
  return () => {
    run.end()
    if (!last) return
    const { picture, at } = last
    smaller(picture).then(
      (small) => keep(key, { picture: small, at }),
      () => undefined,
    )
  }
}
