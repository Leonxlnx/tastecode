// @vitest-environment happy-dom
import { readTheme } from '@harness/themes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WallpaperReply, WallpaperScene } from './wallpaper-engine'
import type { WallpaperCommand } from './wallpaper.worker'

const workers = vi.hoisted(() => [] as FakeWorker[])
class FakeWorker {
  got: WallpaperCommand[] = []
  ended = false
  onmessage: ((e: { data: WallpaperReply }) => void) | null = null
  constructor() {
    workers.push(this)
  }
  postMessage(command: WallpaperCommand) {
    this.got.push(command)
  }
  terminate() {
    this.ended = true
  }
  say(reply: WallpaperReply) {
    this.onmessage?.({ data: reply })
  }
}
vi.mock('./wallpaper.worker?worker&inline', () => ({ default: FakeWorker }))
vi.mock('../../host', () => ({ host: { engine: false }, request: vi.fn() }))

let version = 0
const rain = () =>
  readTheme(
    {
      id: 'rain',
      file: 'theme.json',
      source: JSON.stringify({
        name: 'Rain',
        look: 'dark',
        base: '#101418',
        text: '#dfe6ee',
        accent: '#79b8ff',
        wallpaper: { program: 'rain.glsl', still: '#0b0d10' },
      }),
      programs: { 'rain.glsl': 'vec3 paint(vec2 uv, vec2 px, float t) { return base; }' },
      pictures: [],
      problems: [],
    },
    `v${(version += 1)}`,
  )
const scene: WallpaperScene = {
  width: 800,
  height: 600,
  density: 1,
  dark: true,
  colours: { base: [0, 0, 0], text: [1, 1, 1], accent: [1, 0, 0], card: [0, 0, 0] },
  sliders: {},
  pointer: null,
}

async function start(theme = rain(), run = true) {
  const { runWallpaper } = await import('./wallpaper')
  const onReady = vi.fn()
  const onStopped = vi.fn()
  const wallpaper = runWallpaper({
    theme,
    look: 'dark',
    canvas: {} as OffscreenCanvas,
    scene,
    run,
    onReady,
    onStopped,
  })
  await vi.advanceTimersByTimeAsync(0)
  return { wallpaper, onReady, onStopped, theme, worker: workers.at(-1) }
}

beforeEach(() => {
  vi.useFakeTimers()
  workers.length = 0
  localStorage.clear()
})
afterEach(() => vi.useRealTimers())

describe('a wallpaper program', () => {
  it('is on the page only once it has a whole frame', async () => {
    const { worker, onReady } = await start()
    expect(worker?.got[0]).toMatchObject({ type: 'start', run: true })
    expect(onReady).not.toHaveBeenCalled()
    worker?.say({ type: 'ready', still: false })
    expect(onReady).toHaveBeenCalledWith(false)
  })

  it('is stopped for good with the line that is wrong, until its theme changes', async () => {
    const { worker, onStopped, theme } = await start()
    worker?.say({ type: 'stopped', why: 'build', faults: [{ line: 3, reason: 'no such name' }] })
    expect(onStopped).toHaveBeenCalledWith([
      { file: 'rain.glsl', key: 'line 3', reason: 'no such name', kind: 'error' },
    ])
    expect(worker?.ended).toBe(true)
    const { stoppedBefore } = await import('./wallpaper')
    expect(stoppedBefore(theme, 'dark')).toHaveLength(1)
    expect(stoppedBefore(rain(), 'dark')).toBeUndefined()
  })

  it('is ended when its thread hangs', async () => {
    const { worker, onStopped } = await start()
    await vi.advanceTimersByTimeAsync(18_000)
    expect(worker?.ended).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(worker?.ended).toBe(true)
    expect(onStopped.mock.calls[0]?.[0][0].reason).toContain('too long')
  })

  it('may be silent while it holds still, not while it moves', async () => {
    const { worker, wallpaper, onStopped } = await start()
    worker?.say({ type: 'ready', still: false })
    wallpaper.run(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onStopped).not.toHaveBeenCalled()
    wallpaper.run(true)
    await vi.advanceTimersByTimeAsync(13_000)
    expect(onStopped).toHaveBeenCalled()
  })

  it('that the app went down with twice is not started a third time', async () => {
    const theme = rain()
    // Neither a first frame nor an end: the window was gone.
    await start(theme)
    await start(theme)
    const { onStopped } = await start(theme)
    expect(workers).toHaveLength(2)
    expect(onStopped.mock.calls[0]?.[0][0].reason).toContain('closed twice')
  })
})

describe('how much a program is drawn', () => {
  it('goes with what a point costs', async () => {
    const { pace } = await import('./wallpaper-engine')
    const page = { width: 1600, height: 1000, density: 1.5 }
    const points = 1600 * 1000
    // Cheap: never more points than the limit, whatever the screen.
    const cheap = pace(0, page)
    expect(cheap.mode).toBe('move')
    expect(points * cheap.scale ** 2).toBeLessThanOrEqual(1_600_001)
    expect(pace(16 / points, page)).toMatchObject({ mode: 'move' })
    expect(pace(16 / points, page).scale).toBeLessThan(1)
    expect(pace(200 / points, page)).toEqual({ mode: 'still', scale: 0.5 })
    expect(pace(2_000 / points, page).mode).toBe('stop')
  })
})
