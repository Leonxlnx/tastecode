/**
 * The box a theme's wallpaper is drawn in (ThemeBackdrop.tsx): it says how large the page is, when
 * something may move and where the pointer is, and holds what is drawn as layers. A changed colour
 * or slider goes to the program that runs; another program or picture gets a layer of its own,
 * shown over the one before once it has a whole frame, so an edit is never seen as a gap.
 */
import type { Theme, ThemeLook, ThemeProblem } from '@harness/contracts'
import { themePicture, wallpaperFound } from './store'
import {
  drawnFrom,
  noWallpapers,
  runWallpaper,
  sceneColours,
  stoppedBefore,
  type WallpaperRun,
} from './wallpaper'
import type { WallpaperScene } from './wallpaper-engine'

/** Pointer moves sent to a program at most this often; it eases toward them anyway. */
const POINTER_MS = 40
/** A page out of sight this long gives its graphics memory back. */
const PUT_AWAY_MS = 30_000
/** As long as the fade in backdrop.css, and a little. */
const FADE_MS = 300

export type Shown = {
  theme: Theme
  look: ThemeLook
  sliders: Readonly<Record<string, number>>
  /** How fast it moves, 1 by itself. */
  pace?: number | undefined
}

type Layer = { key: string; box: HTMLElement; run?: WallpaperRun; ready: boolean; end(): void }

/** What a layer is drawn from; the same again needs no new one. */
const keyOf = ({ theme, look }: Shown) => drawnFrom(theme, look)

/** One that did not come over the line is asked for again after this, and not before. */
const ASK_AGAIN_MS = 30_000
/** Pictures that could not be shown, by what is drawn: until when they are left alone, and why. */
const unopened = new Map<string, { until: number; problems: readonly ThemeProblem[] }>()
const leftAlone = (key: string) => {
  const found = unopened.get(key)
  return found && Date.now() < found.until ? found.problems : undefined
}

const shadeOf = ({ theme, look }: Shown) => {
  const wallpaper = theme.sides[look]?.wallpaper
  return wallpaper && wallpaper.kind !== 'colour' ? wallpaper.shade / 100 : 0
}

export class Stage {
  #shown: Shown | undefined
  #layer: Layer | undefined
  /** The one still seen while the one that takes its place has no frame yet. */
  #under: Layer | undefined
  #awake = false
  #seen = true
  #away: ReturnType<typeof setTimeout> | undefined
  #size = { width: 0, height: 0, density: 1 }
  #pointerAt = 0
  readonly #ends: (() => void)[] = []

  constructor(private readonly host: HTMLElement) {
    this.#measure()
    const size = new ResizeObserver(() => {
      if (this.#measure()) this.#layer?.run?.scene(this.#size)
      this.#sync()
    })
    size.observe(host)
    const sight = new IntersectionObserver((entries) => {
      this.#seen = entries.at(-1)?.isIntersecting ?? true
      this.#sync()
    })
    sight.observe(host)
    // A page tab in the background is inert: nothing of it is seen.
    const page = host.closest('.nd-main') ?? host.parentElement
    const inert = new MutationObserver(() => this.#sync())
    if (page) inert.observe(page, { attributes: true, attributeFilter: ['inert'], subtree: true })
    const pointer = (e: PointerEvent) => this.#point(e)
    addEventListener('pointermove', pointer, { passive: true })
    this.#ends.push(
      () => size.disconnect(),
      () => sight.disconnect(),
      () => inert.disconnect(),
      () => removeEventListener('pointermove', pointer),
    )
  }

  /** Draws a theme's wallpaper, or the same one with other colours and sliders. */
  show(next: Shown) {
    const before = this.#shown
    this.#shown = next
    const layer = this.#layer
    if (layer && layer.key === keyOf(next)) {
      if (before?.theme !== next.theme || before.look !== next.look)
        layer.run?.scene({
          dark: next.look === 'dark',
          colours: sceneColours(next.theme, next.look),
          shade: shadeOf(next),
        })
      if (JSON.stringify(before?.sliders) !== JSON.stringify(next.sliders))
        layer.run?.scene({ sliders: next.sliders })
      if (before?.pace !== next.pace) layer.run?.scene({ pace: next.pace })
    }
    this.#sync()
  }

  /** Whether a program may move now: someone is at the app and motion is wanted (awake.ts). */
  move(awake: boolean) {
    this.#awake = awake
    this.#sync()
  }

  end() {
    clearTimeout(this.#away)
    for (const end of this.#ends) end()
    this.#clear()
  }

  #clear() {
    this.#layer?.end()
    this.#under?.end()
    this.#layer = this.#under = undefined
  }

  get #visible() {
    return this.#seen && this.#size.width > 0 && !this.host.closest('[inert]')
  }

  #sync() {
    const visible = this.#visible
    for (const one of [this.#layer, this.#under]) one?.run?.run(visible && this.#awake)
    if (visible) {
      clearTimeout(this.#away)
      this.#away = undefined
      if (this.#shown) this.#draw(this.#shown)
    } else this.#away ??= setTimeout(() => this.#clear(), PUT_AWAY_MS)
  }

  #draw(shown: Shown) {
    const key = keyOf(shown)
    const before = this.#layer
    if (before ? before.key === key : key === '') return
    // One that never showed has nothing to stay for; what is seen stays until the next is there.
    if (before?.ready) this.#under = before
    else before?.end()
    this.#layer = undefined
    const { theme, look } = shown
    const wallpaper = theme.sides[look]?.wallpaper
    const why = stoppedBefore(theme, look) ?? leftAlone(key)
    if (!wallpaper || wallpaper.kind === 'colour' || why) {
      this.#leave()
      // Every edit is a version of its own, and the reason belongs to this one too.
      if (why) wallpaperFound(theme, why)
      return
    }
    if (this.#under?.key === key) {
      // Back to what is still there, as after an Undo.
      this.#layer = this.#under
      this.#under = undefined
      this.#layer.run?.scene(this.#scene(shown))
      return
    }
    const box = document.createElement('div')
    box.className = 'yl-backdrop__layer'
    this.host.append(box)
    const layer: Layer = { key, box, ready: false, end: () => box.remove() }
    this.#layer = layer
    const ready = () => {
      if (this.#layer !== layer) return
      layer.ready = true
      box.dataset['ready'] = ''
      wallpaperFound(this.#shown?.theme ?? theme, [])
      this.#leave(true)
    }
    const stopped = (problems: readonly ThemeProblem[]) => {
      if (this.#layer !== layer) return
      wallpaperFound(this.#shown?.theme ?? theme, problems)
      // The still colour stands in, and nothing starts again until the theme changes.
      this.#fade(layer)
      this.#leave()
      this.#layer = undefined
    }
    if (wallpaper.kind === 'picture') {
      this.#picture(layer, theme, wallpaper.picture, ready, stopped)
      return
    }
    const canvas = document.createElement('canvas')
    box.append(canvas)
    if (typeof canvas.transferControlToOffscreen !== 'function') {
      stopped(noWallpapers(wallpaper.program))
      return
    }
    const run = runWallpaper({
      theme,
      look,
      canvas: canvas.transferControlToOffscreen(),
      scene: this.#scene(shown),
      run: this.#visible && this.#awake,
      onReady: ready,
      onStopped: stopped,
    })
    layer.run = run
    layer.end = () => {
      run.end()
      box.remove()
    }
  }

  #picture(
    layer: Layer,
    theme: Theme,
    name: string,
    ready: () => void,
    stopped: (problems: readonly ThemeProblem[]) => void,
  ) {
    let url: string | undefined
    let ended = false
    layer.end = () => {
      ended = true
      if (url) URL.revokeObjectURL(url)
      layer.box.remove()
    }
    let until = ASK_AGAIN_MS
    const draw = async () => {
      const blob = await themePicture(theme.id, name)
      if (ended) return
      // It is here: if it does not open now it never will, whoever asks for it again.
      until = Infinity
      url = URL.createObjectURL(blob)
      const img = document.createElement('img')
      img.alt = ''
      img.draggable = false
      img.src = url
      await img.decode()
      if (ended) return
      layer.box.append(img)
      ready()
    }
    draw().catch(() => {
      const problems = [
        { file: name, reason: 'The picture could not be opened.', kind: 'error' as const },
      ]
      if (!ended) unopened.set(layer.key, { until: Date.now() + until, problems })
      stopped(problems)
    })
  }

  /** The place of the one that is still seen is taken, by a layer over it or by the still colour. */
  #leave(covered = false) {
    this.#fade(this.#under, covered)
    this.#under = undefined
  }

  /** Takes a layer away: at once from under one that covers it, else by fading it out. */
  #fade(layer: Layer | undefined, under = false) {
    if (!layer) return
    layer.run?.run(false)
    if (!under) delete layer.box.dataset['ready']
    setTimeout(() => layer.end(), FADE_MS)
  }

  #scene(shown: Shown): WallpaperScene {
    const { theme, look, sliders, pace } = shown
    return {
      ...this.#size,
      dark: look === 'dark',
      colours: sceneColours(theme, look),
      sliders,
      shade: shadeOf(shown),
      pointer: null,
      pace,
    }
  }

  /** The page in its own pixels, and the screen's in one of them under the interface zoom. */
  #measure(): boolean {
    const { host } = this
    const zoom = (host as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
    const next = {
      width: host.offsetWidth,
      height: host.offsetHeight,
      density: (devicePixelRatio || 1) * zoom,
    }
    const { width, height, density } = this.#size
    if (next.width === width && next.height === height && next.density === density) return false
    this.#size = next
    return true
  }

  #point(e: PointerEvent) {
    const run = this.#layer?.run
    if (!run || !this.#awake || !this.#visible || e.timeStamp - this.#pointerAt < POINTER_MS) return
    this.#pointerAt = e.timeStamp
    const { left, top, width, height } = this.host.getBoundingClientRect()
    const [x, y] = [(e.clientX - left) / width, 1 - (e.clientY - top) / height]
    run.scene({ pointer: x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null })
  }
}
