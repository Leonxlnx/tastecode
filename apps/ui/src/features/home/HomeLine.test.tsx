// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The picture behind the page: decoded at once, unless a case holds it back. */
const behind = vi.hoisted(() => ({ decoded: Promise.resolve() }))
vi.mock('../backdrop/home', () => ({ useHomePicture: () => 'still.webp' }))
vi.mock('../backdrop/scenes', () => ({ decoded: () => behind.decoded }))

let root: Root
let host: HTMLElement

function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

// A fresh module each time: "New chat has shown in this window" starts over.
async function fresh() {
  vi.resetModules()
  return import('./HomeLine')
}

async function mount(HomeLine: () => React.JSX.Element) {
  await act(async () => root.render(<HomeLine />))
  return host.querySelector('h1')
}

/** The letters' file: there from the start, or when `arrive` says so, or never. */
function letters(there: boolean) {
  let arrive!: (faces: string[]) => void
  const coming = new Promise<string[]>((done) => (arrive = done))
  const fonts = { check: () => there, load: vi.fn(() => coming) }
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  return {
    fonts,
    arrive: () =>
      act(async () => {
        there = true
        arrive(['a face'])
        await coming
      }),
  }
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const how = () => {
  const { wait, arrive, plain } = host.querySelector('h1')!.dataset
  return { wait: wait === 'true', arrive: arrive === 'true', plain: plain === 'true' }
}
const again = async (HomeLine: () => React.JSX.Element) => {
  await act(async () => root.unmount())
  root = createRoot(host)
  await mount(HomeLine)
}

beforeEach(() => {
  prefersReducedMotion(false)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
  behind.decoded = Promise.resolve()
  Reflect.deleteProperty(document, 'fonts')
})

describe('the line above the chat box on New chat', () => {
  it('is a real heading with the one sentence', async () => {
    const { HomeLine, HOME_LINE } = await fresh()
    const heading = await mount(HomeLine)
    expect(heading?.textContent).toBe(HOME_LINE)
    expect(HOME_LINE).toBe('What are we building?')
  })

  it('arrives the first time New chat shows in a window, and is simply there after that', async () => {
    const { HomeLine } = await fresh()
    expect((await mount(HomeLine))?.hasAttribute('data-arrive')).toBe(true)
    await act(async () => root.unmount())
    root = createRoot(host)
    expect((await mount(HomeLine))?.hasAttribute('data-arrive')).toBe(false)
  })

  it('does not move at all under reduced motion', async () => {
    prefersReducedMotion(true)
    const { HomeLine } = await fresh()
    expect((await mount(HomeLine))?.hasAttribute('data-arrive')).toBe(false)
  })
})

describe('the first time, with its letters', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))

  it('there: arrives at once, together with the picture', async () => {
    letters(true)
    let picture!: () => void
    behind.decoded = new Promise<void>((done) => (picture = done))
    const { HomeLine } = await fresh()
    await mount(HomeLine)
    expect(how()).toEqual({ wait: true, arrive: false, plain: false })
    await act(async () => picture())
    expect(how()).toEqual({ wait: false, arrive: true, plain: false })
    // The limit has nothing left to say.
    await pass(1000)
    expect(how()).toEqual({ wait: false, arrive: true, plain: false })
  })

  it('there soon: waits for them, unseen, and then arrives in them', async () => {
    const file = letters(false)
    const { HomeLine, HOME_LINE } = await fresh()
    await mount(HomeLine)
    expect(file.fonts.load).toHaveBeenCalledWith(
      expect.stringMatching(/^500 expanded \d+px "Mona Sans Variable"$/),
      HOME_LINE,
    )
    await pass(200)
    expect(how()).toEqual({ wait: true, arrive: false, plain: false })
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: true, plain: false })
  })

  it('late: arrives without them after the limit, and does not change when they come', async () => {
    const file = letters(false)
    const { HomeLine } = await fresh()
    await mount(HomeLine)
    await pass(399)
    expect(how().wait).toBe(true)
    await pass(1)
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    // The next time the page opens they are there from the start.
    await again(HomeLine)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })

  it('never: arrives without them, and is simply there without them after that', async () => {
    const { fonts } = letters(false)
    fonts.load.mockRejectedValue(new Error('no such file'))
    const { HomeLine } = await fresh()
    await mount(HomeLine)
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    await again(HomeLine)
    expect(how()).toEqual({ wait: false, arrive: false, plain: true })
  })

  it('and without animations: simply there, and once they are there where they are not yet', async () => {
    prefersReducedMotion(true)
    letters(true)
    behind.decoded = new Promise(() => {})
    const now = await fresh()
    await mount(now.HomeLine)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })

    const file = letters(false)
    const { HomeLine } = await fresh()
    await again(HomeLine)
    expect(how().wait).toBe(true)
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })

  it('leaves nothing of the arrival behind once the last word has come', async () => {
    letters(true)
    const { HomeLine } = await fresh()
    await mount(HomeLine)
    const end = (word: Element) =>
      act(async () => void word.dispatchEvent(new Event('animationend', { bubbles: true })))
    const words = [...host.querySelectorAll('.f-home-line__word')]
    await end(words[0]!)
    expect(how().arrive).toBe(true)
    await end(words.at(-1)!)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })
})

// happy-dom lays nothing out and runs no container queries, so these read the rules themselves.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../styles/features/home.css'),
  'utf8',
)
const rule = (selector: RegExp) =>
  css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

const PAGE = '.nd-body:has(> .f-home-line):not(:has(> .f-agentset-welcome))'
const plain = css.replace(/\s+/g, ' ')
const page = (rest: string) => plain.split(`${PAGE}${rest} { `)[1]?.split('}')[0] ?? ''

describe('where the line stands', () => {
  it('is not shown while the first-run sheet is up, and the page keeps its own layout then', () => {
    expect(rule(/\.nd-body:has\(>\s*\.f-agentset-welcome\)\s*>\s*\.f-home-line/)).toMatch(
      /display:\s*none/,
    )
    // Every rule that lays the page out says "with the line, and without the sheet".
    expect(plain).not.toMatch(/\.nd-body:has\(> \.f-home-line\) \{/)
  })

  it('stands in the middle together with the box at rest, which grows downwards from there', () => {
    // The room above is half of what the line and the resting box leave: the box's own height is
    // not in it, so the line stays still while the box grows.
    expect(page('::before').replace(/\s/g, '')).toContain(
      'height:max(0px,(100cqh-var(--f-home-size)*1.1*var(--f-home-lines)-var(--f-home-gap)-var(--f-home-box))/2)',
    )
    expect(page('')).toMatch(/container: f-home \/ size/)
    // That room gives way only once the box has none left below.
    expect(page('')).toMatch(/grid-template-rows: minmax\(0, auto\) auto auto minmax\(0, 1fr\)/)
    // As much above as below, so the middle is the page's.
    expect(page('')).toMatch(/padding-block: 24px;/)
    expect(page(' > .yl-chat')).toMatch(/grid-row: 3/)
    expect(rule(/\n\.f-home-line/)).toMatch(/grid-row:\s*2/)
  })

  it('has the box’s note under the box, with room of its own, not between it and the line', () => {
    expect(page(' > .yl-chat .yl-chat__note')).toMatch(/top: calc\(100% \+ 14px\); bottom: auto/)
    expect(page(':has(.yl-chat__note)')).toMatch(/minmax\(32px, 1fr\)/)
  })

  it('goes on two lines on a narrow page and is left out only where the box alone fills it', () => {
    expect(plain).toMatch(/@container f-home \(width < 500px\) \{[^@]*--f-home-lines: 2/)
    expect(plain).toMatch(
      /@container f-home \(height < 216px\)[^{]*\{ \.f-home-line \{ display: none/,
    )
  })

  it('is written in its own font from the first paint: never in another one first', () => {
    expect(rule(/@font-face/)).toMatch(/font-display:\s*block/)
    expect(rule(/@font-face/)).toMatch(/mona-sans-latin-wdth-normal\.woff2/)
  })

  it('runs into the tint the background names, and is all ink without one or in forced colours', () => {
    expect(plain).toMatch(/var\(--home-tint, /)
    // The fill is cut to the word's box: it reaches under the "g" and takes no room for that.
    const last = rule(/\n\.f-home-line__word\[data-last\]/)
    const [, room] = last.match(/padding-bottom:\s*([\d.]+)em/) ?? []
    expect(Number(room)).toBeGreaterThan(0.1)
    expect(last).toContain(`margin-bottom: -${room}em`)
    expect(plain).toMatch(
      /@media \(forced-colors: active\) \{ \.f-home-line__word\[data-last\] \{ background: none/,
    )
  })

  // In light the line turned dark at once, on the dark picture that stands until the light one is there.
  it('keeps the look of the picture behind it until the next one comes, and changes with it', () => {
    const layer = '> .yl-backdrop-layer'
    for (const look of ['dark', 'light'])
      expect(plain).toContain(
        `.nd-body:has(${layer}:not([data-shown], [data-leaving])):has( ${layer}[data-shown][data-leaving='under'][data-look='${look}'] ) > .f-home-line { color-scheme: ${look}; }`,
      )
    const backdrop = readFileSync('src/styles/features/backdrop.css', 'utf8')
    const fade = /\.yl-backdrop-layer \{[^}]*opacity (\d+ms var\(--[\w-]+\))/.exec(backdrop)?.[1]
    expect(fade).toBeDefined()
    expect(plain).toContain(
      `.nd-body:has(${layer}[data-shown]:not([data-leaving])):has( ${layer}[data-leaving='under'] ) > .f-home-line > .f-home-line__text { transition: --f-home-ink ${fade}, --f-home-tint ${fade}; }`,
    )
    // Its colors follow the look set there: none is chosen by the page's own, a theme's neither.
    const own = rule(/\n\.f-home-line__text/)
    for (const name of ['text', 'faint'])
      expect(own).toMatch(
        new RegExp(
          `light-dark\\(var\\(--th-${name}-light, #\\w+\\), var\\(--th-${name}-dark, #\\w+\\)\\)`,
        ),
      )
    expect(own).not.toMatch(/--th-(text|text-faint)[,)]/)
    expect(backdrop).not.toMatch(/data-theme[^{]*\{\s*--home-tint/)
    expect(backdrop.match(/--home-tint: light-dark\(/g)).toHaveLength(4)
  })

  it('arrives by opacity and transform only, within 900 ms, and not under reduced motion', () => {
    const frames = css.match(/@keyframes f-home-line-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(frames).toMatch(/opacity/)
    expect(frames.replace(/opacity|transform|from|translateY\([^)]*\)|[\s{}:;0-9.]/g, '')).toBe('')
    const [, each, step] = plain.match(/f-home-line-in (\d+)ms .*?var\(--at\) \* (\d+)ms/) ?? []
    expect(Number(each) + 3 * Number(step)).toBeLessThan(900)
    expect(plain).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{ \.f-home-line__text\[data-arrive\] > \.f-home-line__word, [^{}]*\{ animation: none/,
    )
  })

  it('has the picture behind it wait for it and arrive as long as it does, and no longer held then', () => {
    const picture = ':is(.yl-backdrop__pic, .yl-backdrop__gl)'
    const from = (state: string) =>
      `.nd-body:has(> .f-home-line > .f-home-line__text[data-${state}]) > .yl-backdrop-layer ${picture}`
    expect(plain).toContain(
      `.f-home-line__text[data-wait], ${from('wait')} { opacity: 0; transition: none; }`,
    )
    expect(plain).toContain(`${from('arrive')} { animation: f-home-picture-in 760ms`)
  })
})
