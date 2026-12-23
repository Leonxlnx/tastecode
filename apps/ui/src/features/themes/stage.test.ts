// @vitest-environment happy-dom
import type { Theme, ThemeProblem } from '@harness/contracts'
import { readTheme } from '@harness/themes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WallpaperScene } from './wallpaper-engine'

type Run = {
  scene: ReturnType<typeof vi.fn>
  run: ReturnType<typeof vi.fn>
  end: ReturnType<typeof vi.fn>
  ready: () => void
  stop: (problems: ThemeProblem[]) => void
  running: boolean
  start: WallpaperScene
}
const made = vi.hoisted(() => ({
  runs: [] as Run[],
  stopped: new Set<string>(),
  found: [] as unknown[],
  asked: 0,
  away: false,
}))
vi.mock('./wallpaper', () => ({
  noWallpapers: () => [],
  drawnFrom: (theme: Theme) => {
    const wallpaper = theme.sides.dark?.wallpaper
    return !wallpaper || wallpaper.kind === 'colour'
      ? ''
      : JSON.stringify([wallpaper.picture, theme.pictures, theme.programs])
  },
  stoppedBefore: (theme: Theme) => (made.stopped.has(theme.version) ? [] : undefined),
  sceneColours: (theme: Theme) => theme.sides.dark?.base,
  runWallpaper: (options: {
    run: boolean
    scene: WallpaperScene
    onReady: () => void
    onStopped: (problems: ThemeProblem[]) => void
  }) => {
    const run: Run = {
      scene: vi.fn(),
      run: vi.fn(),
      end: vi.fn(),
      ready: options.onReady,
      stop: options.onStopped,
      running: options.run,
      start: options.scene,
    }
    made.runs.push(run)
    return run
  },
}))
vi.mock('./store', () => ({
  themePicture: async () => {
    made.asked += 1
    if (made.away) throw new Error('The line is down.')
    return new Blob([])
  },
  wallpaperFound: (_theme: Theme, problems: unknown) => made.found.push(problems),
}))
import { Stage } from './stage'

const theme = (version: string, base = '#101418', body = 'return base;', shade = 40) =>
  readTheme(
    {
      id: 'rain',
      file: 'theme.json',
      source: JSON.stringify({
        name: 'Rain',
        look: 'dark',
        base,
        text: '#dfe6ee',
        accent: '#79b8ff',
        wallpaper: { program: 'rain.glsl', still: '#0b0d10', shade },
      }),
      programs: { 'rain.glsl': `vec3 paint(vec2 uv, vec2 px, float t) { ${body} }` },
      pictures: [],
      problems: [],
    },
    version,
  )

let host: HTMLElement
let stage: Stage
const layers = () => [...host.querySelectorAll('.yl-backdrop__layer')]
const show = (one: Theme, sliders = {}) => stage.show({ theme: one, look: 'dark', sliders })

beforeEach(() => {
  vi.useFakeTimers()
  made.runs.length = 0
  made.found.length = 0
  made.stopped.clear()
  made.asked = 0
  made.away = false
  class Observer {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('IntersectionObserver', Observer)
  HTMLCanvasElement.prototype.transferControlToOffscreen = () => ({}) as OffscreenCanvas
  document.body.innerHTML = '<div class="nd-main"><div class="page"><div></div></div></div>'
  host = document.querySelector('.page > div')!
  Object.defineProperties(host, { offsetWidth: { value: 800 }, offsetHeight: { value: 600 } })
  stage = new Stage(host)
})
afterEach(() => {
  stage.end()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the box a wallpaper is drawn in', () => {
  it('shows a program once it has a whole frame', () => {
    show(theme('1'))
    expect(layers()).toHaveLength(1)
    expect(layers()[0]?.hasAttribute('data-ready')).toBe(false)
    made.runs[0]?.ready()
    expect(layers()[0]?.hasAttribute('data-ready')).toBe(true)
  })

  it('gives another colour or slider to the program that runs', () => {
    show(theme('1'))
    show(theme('2', '#201018'), { rain: 1 })
    expect(made.runs).toHaveLength(1)
    expect(made.runs[0]?.scene).toHaveBeenCalledWith({
      dark: true,
      colours: '#201018',
      shade: 0.4,
    })
    expect(made.runs[0]?.scene).toHaveBeenCalledWith({ sliders: { rain: 1 } })
  })

  it('has the program lay the shade, and tells it another one', () => {
    show(theme('1'))
    expect(made.runs[0]?.start.shade).toBe(0.4)
    show(theme('2', '#101418', 'return base;', 75))
    expect(made.runs).toHaveLength(1)
    expect(made.runs[0]?.scene).toHaveBeenCalledWith(expect.objectContaining({ shade: 0.75 }))
  })

  it('keeps an edited program’s picture until the new one has a frame', () => {
    show(theme('1'))
    made.runs[0]?.ready()
    show(theme('2', '#101418', 'return accent;'))
    expect(layers()).toHaveLength(2)
    expect(layers()[0]?.hasAttribute('data-ready')).toBe(true)
    made.runs[1]?.ready()
    vi.advanceTimersByTime(400)
    expect(layers()).toHaveLength(1)
    expect(made.runs[0]?.end).toHaveBeenCalled()
  })

  it('keeps nothing of the wallpapers that were passed by on the way', () => {
    show(theme('1'))
    made.runs[0]?.ready()
    show(theme('2', '#101418', 'return accent;'))
    show(theme('3', '#101418', 'return text;'))
    // The second never showed; the first is what is seen until the third has a frame.
    expect(made.runs[1]?.end).toHaveBeenCalled()
    expect(made.runs[0]?.end).not.toHaveBeenCalled()
    made.runs[2]?.ready()
    vi.advanceTimersByTime(400)
    expect(made.runs[0]?.end).toHaveBeenCalled()
    expect(layers()).toHaveLength(1)
  })

  it('goes back to the one that is still there, without starting it again', () => {
    show(theme('1'))
    made.runs[0]?.ready()
    show(theme('2', '#101418', 'return accent;'))
    show(theme('3', '#201018'))
    expect(made.runs).toHaveLength(2)
    expect(made.runs[1]?.end).toHaveBeenCalled()
    expect(made.runs[0]?.scene).toHaveBeenLastCalledWith(
      expect.objectContaining({ colours: '#201018' }),
    )
    vi.advanceTimersByTime(400)
    expect(layers()).toHaveLength(1)
    expect(layers()[0]?.hasAttribute('data-ready')).toBe(true)
  })

  it('leaves the still colour when a program is stopped, and does not start it again', () => {
    const one = theme('1')
    show(one)
    made.stopped.add('1')
    made.runs[0]?.stop([{ file: 'rain.glsl', reason: 'no', kind: 'error' }])
    vi.advanceTimersByTime(400)
    expect(layers()).toEqual([])
    expect(made.found.at(-1)).toHaveLength(1)
    show(one)
    expect(made.runs).toHaveLength(1)
  })

  const picture = (version: string) => {
    const own = { name: 'city.png', mimeType: 'image/png', bytes: 9, version } as const
    return readTheme(
      {
        id: 'city',
        file: 'theme.json',
        source: JSON.stringify({
          name: 'City',
          look: 'dark',
          base: '#101418',
          text: '#dfe6ee',
          accent: '#79b8ff',
          wallpaper: { picture: 'city.png' },
        }),
        pictures: [own],
      },
      version,
    )
  }
  const opens = (how: () => Promise<void>) =>
    Object.assign(HTMLImageElement.prototype, { decode: how })

  it('asks once for a picture that does not open, until it is another one', async () => {
    opens(() => Promise.reject(new Error('cut off')))
    show(picture('p1'))
    await vi.advanceTimersByTimeAsync(400)
    expect(made.found.at(-1)).toHaveLength(1)
    for (let i = 0; i < 5; i += 1) show(picture('p1'))
    await vi.advanceTimersByTimeAsync(120_000)
    show(picture('p1'))
    expect(made.asked).toBe(1)
    opens(() => Promise.resolve())
    show(picture('p2'))
    await vi.advanceTimersByTimeAsync(0)
    expect(made.asked).toBe(2)
    expect(layers()[0]?.hasAttribute('data-ready')).toBe(true)
  })

  it('asks again, a little later, for one that did not come over the line', async () => {
    opens(() => Promise.resolve())
    made.away = true
    show(picture('p3'))
    await vi.advanceTimersByTimeAsync(0)
    show(picture('p3'))
    expect(made.asked).toBe(1)
    made.away = false
    await vi.advanceTimersByTimeAsync(31_000)
    show(picture('p3'))
    expect(made.asked).toBe(2)
  })

  it('moves only while someone is at the app and the page is the one in front', async () => {
    show(theme('1'))
    expect(made.runs[0]?.running).toBe(false)
    stage.move(true)
    expect(made.runs[0]?.run).toHaveBeenLastCalledWith(true)
    host.parentElement?.setAttribute('inert', '')
    stage.move(true)
    expect(made.runs[0]?.run).toHaveBeenLastCalledWith(false)
    // Out of sight for long, it gives its graphics memory back, and draws again when seen.
    vi.advanceTimersByTime(31_000)
    expect(made.runs[0]?.end).toHaveBeenCalled()
    host.parentElement?.removeAttribute('inert')
    stage.move(true)
    expect(made.runs).toHaveLength(2)
  })
})
