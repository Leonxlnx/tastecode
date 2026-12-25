// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const theme = vi.hoisted(() => ({ id: 'syntax' }))
vi.mock('../themes', () => ({ useCurrentTheme: () => theme }))

import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { BarLens, CORNER, LENS, span } from './BarLens'

let root: Root
let host: HTMLElement
let resized = () => {}
const size = { width: 720, height: 152 }

beforeEach(async () => {
  theme.id = BUILT_IN_THEME_ID
  Object.assign(size, { width: 720, height: 152 })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(then: () => void) {
        resized = then
      }
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('form')
  Object.defineProperty(host, 'offsetWidth', { get: () => size.width })
  Object.defineProperty(host, 'offsetHeight', { get: () => size.height })
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const show = () => act(async () => root.render(<BarLens />))
const places = () =>
  [...host.querySelectorAll('feImage')].map((piece) =>
    ['x', 'y', 'width', 'height'].map((name) => Number(piece.getAttribute(name))),
  )

describe('what New chat’s box is seen through', () => {
  it('has its rim in eight pieces that lie edge to edge around the body', async () => {
    await show()
    expect(host.querySelector('filter')?.id).toBe(LENS)
    expect(places()).toHaveLength(8)
    // The body is one px larger than the box on each side: the hairline's place.
    expect(places()[0]).toEqual([0, 0, CORNER, CORNER])
    expect(places()[1]).toEqual([CORNER, 0, 722 - 2 * CORNER, CORNER])
    expect(places()[7]).toEqual([722 - CORNER, 154 - CORNER, CORNER, CORNER])
  })

  it('follows the box as it grows, with the same pictures', async () => {
    await show()
    const pictures = () =>
      [...host.querySelectorAll('feImage')].map((one) => one.outerHTML.match(/href="[^"]*"/)?.[0])
    const before = pictures()
    size.height = 260
    resized()
    expect(places()[3]).toEqual([0, CORNER, CORNER, 262 - 2 * CORNER])
    expect(places()[7]?.[1]).toBe(262 - CORNER)
    expect(pictures()).toEqual(before)
  })

  it('never has a piece of less than nothing, however small the box', () => {
    expect(span(60, 'middle')).toEqual([CORNER, 0])
    expect(span(40, 'end')).toEqual([0, CORNER])
  })

  it('is not there under a theme: the box has the theme’s own colours then', async () => {
    theme.id = 'another'
    await show()
    expect(host.childElementCount).toBe(0)
  })
})

// happy-dom draws nothing, so the rules are read themselves.
const read = (file: string) =>
  readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../../styles', file),
    'utf8',
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
const extras = read('features/composer.css')
const desktop = read('desktop.css')

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
const light = (colour: readonly number[]) => {
  const [r, g, b] = colour.map((v) =>
    v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (one: readonly number[], other: readonly number[]) => {
  const [low, high] = [light(one), light(other)].sort((x, y) => x - y)
  return (high! + 0.05) / (low! + 0.05)
}
/** `rgb(r g b / a%)` over a colour. */
const over = (paint: string, under: readonly number[]) => {
  const [r, g, b, a] = paint.match(/[\d.]+/g)!.map(Number)
  return [r!, g!, b!].map((v, i) => (v * a!) / 100 + under[i]! * (1 - a! / 100))
}
const pair = (rule: string, name: string) =>
  rule
    .match(
      new RegExp(`${name}: light-dark\\(((?:rgb\\([^)]*\\)|#\\w+)), ((?:rgb\\([^)]*\\)|#\\w+))\\)`),
    )!
    .slice(1)

describe('the box over a background', () => {
  const glass =
    "html:not([data-render='soft']) .nd-body:has(.yl-backdrop) > .yl-chat:has(> .f-composer-lens)"
  const ink = extras
    .split(' .nd-body:has(.yl-backdrop) > .yl-chat:has(> .f-composer-lens) { ')[1]!
    .split('}')[0]!
  const body = extras.split(`${glass}::before { `)[1]!.split('}')[0]!
  const paper = extras.split(`${glass} .yl-chat__paper::after { `)[1]!.split('}')[0]!

  it('is seen through with the lens only, and never when drawn in software', () => {
    expect(body).toContain(`backdrop-filter: url('#${LENS}')`)
    expect(extras.match(/backdrop-filter: url/g)).toHaveLength(1)
    expect(desktop.split('.yl-chat::before { ')[1]?.split('}')[0]).not.toContain('backdrop-filter')
  })

  it.each([
    ['light', 0],
    ['dark', 1],
  ] as const)('keeps every word at 4.5:1, over white and over black, %s', (_look, at) => {
    for (const behind of [
      [255, 255, 255],
      [0, 0, 0],
    ]) {
      const foot = over(pair(body, 'background')[at]!, behind)
      const upper = over(pair(paper, 'background')[at]!, foot)
      for (const name of ['--yl-chat-hint', '--nd-text', '--nd-text-2', '--nd-text-3'])
        expect(contrast(channels(pair(ink, name)[at]!), upper), name).toBeGreaterThanOrEqual(4.5)
      // The foot's words: No folder, Local.
      expect(contrast(channels(pair(ink, '--nd-text-2')[at]!), foot)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('is solid where less transparency is asked for, and plain in the system’s own colours', () => {
    const less = extras.split('@media (prefers-reduced-transparency: reduce) { ')[1]!
    expect(less.split('}')[0]).toMatch(/backdrop-filter: none/)
    const forced = extras.split('@media (forced-colors: active) { ')[1]!
    expect(forced.split('}')[0]).toMatch(/background: Canvas; backdrop-filter: none/)
  })
})

describe('the box in a chat', () => {
  it('is the same box, solid: nothing is filtered over what scrolls', () => {
    expect(desktop.split('.yl-chat[data-docked]::before { ')[1]?.split('}')[0]).toMatch(
      /background: var\(--yl-paper\)/,
    )
    expect(desktop).toMatch(/\.yl-chat\[data-docked\] \.yl-chat__paper \{ display: none/)
  })

  it('has one hairline and one shade everywhere, a little clearer while typing', () => {
    expect(desktop).toMatch(
      /\.yl-chat::after \{[^}]*inset 0 0 0 var\(--yl-chat-edge-w\) var\(--yl-chat-edge\), var\(--yl-chat-shadow\)/,
    )
    expect(desktop).toMatch(/\.yl-chat:focus-within \{ --yl-chat-edge: var\(--yl-chat-edge-on\)/)
  })
})
