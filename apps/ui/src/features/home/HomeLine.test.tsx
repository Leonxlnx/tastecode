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

describe('where the line stands', () => {
  it('is not shown while the first-run sheet is up, and the page keeps its own layout then', () => {
    expect(rule(/\.nd-body:has\(>\s*\.f-agentset-welcome\)\s*>\s*\.f-home-line/)).toMatch(
      /display:\s*none/,
    )
    expect(css).toMatch(
      /\.nd-body:has\(>\s*\.f-home-line\):not\(:has\(>\s*\.f-agentset-welcome\)\)\s*\{/,
    )
  })

  it('keeps the chat box in the middle row between two equal ones, so it never moves for the line', () => {
    expect(
      rule(/\.nd-body:has\(>\s*\.f-home-line\):not\(:has\(>\s*\.f-agentset-welcome\)\)/),
    ).toMatch(/grid-template-rows:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/)
    expect(
      rule(
        /\.nd-body:has\(>\s*\.f-home-line\):not\(:has\(>\s*\.f-agentset-welcome\)\)\s*>\s*\.yl-chat/,
      ),
    ).toMatch(/grid-row:\s*2/)
  })

  it('steps aside where the page is too low for it: the chat box wins', () => {
    expect(rule(/\.f-home-line/)).toMatch(/container:\s*f-home-line\s*\/\s*size/)
    expect(css).toMatch(
      /@container f-home-line \(height < \d+px\)\s*\{\s*\.f-home-line__text\s*\{\s*visibility:\s*hidden/,
    )
  })

  it('arrives by opacity and transform only, and not under reduced motion', () => {
    const frames = css.match(/@keyframes f-home-line-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(frames).toMatch(/opacity/)
    expect(frames.replace(/opacity|transform|from|translateY\([^)]*\)|[\s{}:;0-9.]/g, '')).toBe('')
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.f-home-line__text\[data-arrive\]\s*\{\s*animation:\s*none/,
    )
  })
})
