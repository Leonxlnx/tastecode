import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WallpaperEngine, type WallpaperReply, type WallpaperScene } from './wallpaper-engine'

const drawArrays = vi.fn()
/** How long the card takes for what it was given last, in ms. */
let takes = (_drawn: number) => 0
let since = 0
/** A graphics card that builds everything and is done as soon as that. */
const card = new Proxy(
  {
    CONDITION_SATISFIED: 1,
    fenceSync: () => ((since = performance.now()), {}),
    clientWaitSync: () =>
      performance.now() - since >= takes(drawArrays.mock.calls.length) ? 1 : 2,
    isContextLost: () => false,
    getExtension: () => null,
    getProgramParameter: () => 1,
    getActiveUniform: () => null,
    getShaderInfoLog: () => '',
    drawArrays,
    // Nobody's promise.
    then: null,
  } as Record<string, unknown>,
  {
    get: (known, name: string) =>
      name in known ? known[name] : /^[A-Z]/.test(name) ? 0 : () => ({}),
  },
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

beforeEach(() => {
  vi.useFakeTimers()
  drawArrays.mockClear()
  takes = () => 0
})
afterEach(() => vi.useRealTimers())

it('a pointer that moves wakes no wallpaper that holds still; a colour does', async () => {
  const said: WallpaperReply[] = []
  const canvas = { width: 1, height: 1, getContext: () => card, addEventListener: vi.fn() }
  const engine = new WallpaperEngine(
    { canvas: canvas as never, shader: '', scene, run: false } as never,
    (reply) => said.push(reply),
    () => [],
  )
  void engine.live()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(said.map((one) => one.type)).toContain('ready')
  const before = drawArrays.mock.calls.length
  for (let at = 0; at < 25; at += 1) {
    engine.set({ pointer: [at / 25, 0.5] })
    await vi.advanceTimersByTimeAsync(40)
  }
  expect(drawArrays).toHaveBeenCalledTimes(before)
  engine.set({ dark: false })
  await vi.advanceTimersByTimeAsync(40)
  expect(drawArrays).toHaveBeenCalledTimes(before + 1)
  engine.end()
})

const start = () => {
  const said: string[] = []
  const canvas = { width: 1, height: 1, getContext: () => card, addEventListener: vi.fn() }
  const engine = new WallpaperEngine(
    { canvas: canvas as never, shader: '', scene, run: false } as never,
    (reply) => void (reply.type === 'alive' || said.push(reply.type)),
    () => [],
  )
  void engine.live()
  return { engine, said }
}

it('one busy moment does not cost a theme its wallpaper', async () => {
  // The first look at more points falls into it: two tries on few points, then this one.
  takes = (drawn) => (drawn === 3 || drawn === 4 ? 700 : 0)
  const { engine, said } = start()
  await vi.advanceTimersByTimeAsync(8_000)
  expect(said).toEqual(['ready'])
  engine.end()
})

it('a program that is too slow every time is stopped', async () => {
  takes = () => 700
  const { engine, said } = start()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(said).toEqual(['stopped'])
  engine.end()
})
