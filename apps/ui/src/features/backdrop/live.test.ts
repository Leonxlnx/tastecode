// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setThemeChoice } from '../../theme'
import { cueGround, LiveCanvas, type LiveFrame, type Painter } from './live'

/** As much of WebGL2 as the canvas itself touches; `chip` is what it says draws it. */
let chip = 'A graphics card'
let gone = 0
const gl = {
  getExtension: (name: string) =>
    name === 'WEBGL_lose_context'
      ? { loseContext: () => (gone += 1) }
      : { UNMASKED_RENDERER_WEBGL: 1 },
  getParameter: () => chip,
  viewport: () => undefined,
}

let frames: ((now: number) => void)[] = []
let clock = 0
let focused = true
let calm = false
/** Runs the page for `ms` at 60 frames a second and answers how many frames were asked for. */
function run(ms: number) {
  let asked = 0
  for (const end = clock + ms; clock < end;) {
    clock += 1000 / 60
    const due = frames
    frames = []
    asked += due.length
    for (const frame of due) frame(clock)
  }
  return asked
}

function made(options: { alive: boolean; chip?: boolean }, painter: Partial<Painter> = {}) {
  const canvas = document.createElement('canvas')
  Object.defineProperty(canvas, 'clientWidth', { value: 1000 })
  Object.defineProperty(canvas, 'clientHeight', { value: 700 })
  canvas.getContext = (() => gl) as never
  const drawn: LiveFrame[] = []
  const live = LiveCanvas.create(
    canvas,
    () => ({ ...painter, draw: (frame) => void drawn.push(frame) }),
    options,
  )
  return { live, drawn, canvas }
}

beforeEach(() => {
  chip = 'A graphics card'
  frames = []
  clock = 1000
  gone = 0
  focused = true
  calm = false
  vi.stubGlobal('requestAnimationFrame', (frame: (now: number) => void) => frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion') && calm,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a living background', () => {
  it('begins as the still picture and draws nothing more while it stands', () => {
    const { drawn } = made({ alive: false })
    run(100)
    expect(drawn).toHaveLength(1)
    expect(drawn[0]).toMatchObject({ seconds: 0, bloom: 1, wave: 1, glow: 0 })
    expect(run(5000)).toBe(0)
  })

  it('draws once more while it stands for another size, another look and what it is told, and only then', () => {
    let resized = () => undefined as void
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(tell: () => void) {
          resized = tell
        }
        observe() {}
        disconnect() {}
      },
    )
    setThemeChoice('light')
    const { live, drawn } = made({ alive: false })
    run(3000)
    expect(drawn).toHaveLength(1)
    const changes = [() => resized(), () => setThemeChoice('dark'), () => live!.live(false)]
    for (const [at, change] of changes.entries()) {
      change()
      run(3000)
      expect(drawn).toHaveLength(at + 2)
    }
    expect(drawn.at(-1)!.seconds).toBe(0)
    expect(run(5000)).toBe(0)
    live!.dispose()
  })

  it('comes up to speed and to rest softly, and then asks for no frame at all', () => {
    const { live, drawn } = made({ alive: true })
    run(200)
    // Hardly moved yet: from the still picture there is no jump.
    expect(drawn.at(-1)!.seconds).toBeLessThan(0.02)
    run(4800)
    const moved = drawn.at(-1)!.seconds
    expect(moved).toBeGreaterThan(3.5)
    // About 30 drawn frames a second, not one per refresh.
    expect(drawn.length).toBeLessThan(170)
    live!.live(false)
    run(2000)
    const rest = drawn.at(-1)!.seconds
    expect(rest).toBeGreaterThan(moved)
    expect(rest).toBeLessThan(moved + 1.2)
    expect(run(5000)).toBe(0)
    // It goes on from where it stood.
    live!.live(true)
    run(100)
    expect(drawn.at(-1)!.seconds).toBeCloseTo(rest, 1)
  })

  it('stands at once when the window loses the person, and with reduced motion', () => {
    for (const why of ['unfocused', 'reduced']) {
      focused = true
      calm = false
      const { live, drawn } = made({ alive: true })
      run(4000)
      const moved = drawn.at(-1)!.seconds
      if (why === 'unfocused') focused = false
      else calm = true
      live!.live(false)
      run(100)
      expect(drawn.at(-1)!.seconds).toBeCloseTo(moved, 2)
      expect(run(3000)).toBe(0)
      live!.dispose()
    }
  })

  it('answers work only while someone is there, and catches up when they are back', () => {
    const { live, drawn } = made({ alive: false })
    run(100)
    focused = false
    cueGround('pulse')
    cueGround('work')
    expect(run(3000)).toBe(0)
    focused = true
    live!.live(true)
    run(3000)
    expect(drawn.at(-1)!.glow).toBeGreaterThan(0.6)
    // The wave was for a moment that is over.
    expect(drawn.every((frame) => frame.wave === 1)).toBe(true)
    live!.dispose()
  })

  it('is not made without WebGL, where it cannot be built, or where the processor would draw a picture', () => {
    const canvas = document.createElement('canvas')
    canvas.getContext = (() => null) as never
    const build = () => ({ draw: () => undefined })
    expect(LiveCanvas.create(canvas, build, { alive: true })).toBeNull()
    canvas.getContext = (() => gl) as never
    const broken = () => {
      throw new Error('no such uniform')
    }
    expect(LiveCanvas.create(canvas, broken, { alive: true })).toBeNull()
    chip = 'Google SwiftShader'
    expect(made({ alive: true, chip: true }).live).toBeNull()
    // The gradient still draws its one frame there, and never moves.
    const { drawn } = made({ alive: true })
    run(3000)
    expect(drawn).toHaveLength(1)
  })

  it('draws a picture of cells in whole device pixels, and a soft one no bigger than it needs', () => {
    vi.stubGlobal('devicePixelRatio', 1.25)
    const cells = made({ alive: false }, { cell: 2 })
    run(50)
    // 2 CSS px at 125 % are 2.5 device px: 3 whole ones.
    const { px, width } = cells.drawn[0]!
    expect(1.25 / px).toBe(3)
    expect(width).toBe(Math.ceil((1000 * 1.25) / 3) + 1)
    expect(cells.canvas.style.width).toBe(`${(width * 3) / 1.25}px`)
    // As many cells across a page of any size: 1000 CSS px are 1250 device px, so 250 cells of 5.
    const even = made({ alive: false }, { cell: (box) => box.width / 250 })
    run(50)
    expect(even.drawn[0]!.width).toBe(251)
    const soft = made({ alive: false }, { most: 100_000 })
    run(50)
    expect(soft.drawn[0]!.width * soft.drawn[0]!.height).toBeLessThan(100_500)
    expect(soft.drawn[0]!.box).toEqual({ width: 1000, height: 700 })
  })

  it('gives its context back when the page is left', () => {
    const { live } = made({ alive: true })
    run(500)
    live!.dispose()
    expect(gone).toBe(1)
    expect(run(1000)).toBe(0)
  })
})
