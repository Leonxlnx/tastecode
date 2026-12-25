// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
    expect(plain).toMatch(
      /@media \(forced-colors: active\) \{ \.f-home-line__word\[data-last\] \{ background: none/,
    )
  })

  it('arrives by opacity and transform only, within 900 ms, and not under reduced motion', () => {
    const frames = css.match(/@keyframes f-home-line-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(frames).toMatch(/opacity/)
    expect(frames.replace(/opacity|transform|from|translateY\([^)]*\)|[\s{}:;0-9.]/g, '')).toBe('')
    const [, each, step] = plain.match(/f-home-line-in (\d+)ms .*?var\(--at\) \* (\d+)ms/) ?? []
    expect(Number(each) + 3 * Number(step)).toBeLessThan(900)
    expect(plain).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{ \.f-home-line__text\[data-arrive\] > \.f-home-line__word \{ animation: none/,
    )
  })
})
