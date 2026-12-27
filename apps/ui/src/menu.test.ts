// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { light } from './menu'

/** What runs on each element: the test page has no animations of its own. */
type Run = { on: Element; frames: Keyframe[]; cancelled: boolean; end: () => void }
let runs: Run[]
const had = Element.prototype.animate

beforeEach(() => {
  runs = []
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    let end!: () => void
    const finished = new Promise<void>((resolve) => (end = resolve))
    const run: Run = { on: this, frames, cancelled: false, end }
    runs.push(run)
    return { finished, cancel: () => (run.cancelled = true) } as unknown as Animation
  } as typeof Element.prototype.animate
})
afterEach(() => {
  Element.prototype.animate = had
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function menu() {
  document.body.innerHTML = '<div><span></span><button></button><button></button></div>'
  const rows = [...document.querySelectorAll('button')]
  rows.forEach((row, i) => Object.defineProperty(row, 'offsetTop', { value: i * 32 }))
  return { glow: document.querySelector('span')!, rows }
}
/** How far the light has come, as the browser would say it. */
const drawn = (opacity: string) =>
  vi
    .spyOn(window, 'getComputedStyle')
    .mockReturnValue({ opacity, transform: 'none' } as CSSStyleDeclaration)
const leaving = () =>
  runs.filter((run) => 'opacity' in run.frames[0]! && run.frames[1]!.opacity === 0)

describe('the light on a menu’s row', () => {
  it('ends its way in as the pointer leaves, so nothing shines on and is then gone at once', () => {
    const { glow, rows } = menu()
    light(glow, rows[0])
    const cameIn = runs.filter((run) => run.on === glow)
    expect(cameIn).toHaveLength(2)
    drawn('0.4')
    light(glow, null)
    expect(cameIn.every((run) => run.cancelled)).toBe(true)
    expect(glow.style.opacity).toBe('0')
  })

  it('goes from as far as it had come, on a copy that is gone in the end', async () => {
    const { glow, rows } = menu()
    light(glow, rows[0])
    drawn('0.4')
    light(glow, null)
    expect(leaving()).toHaveLength(1)
    expect(leaving()[0]!.frames[0]!.opacity).toBe('0.4')
    expect(document.querySelectorAll('span')).toHaveLength(2)
    for (const run of runs) run.end()
    await Promise.resolve()
    await Promise.resolve()
    expect([...document.querySelectorAll('span')]).toEqual([glow])
  })

  it('leaves one row and comes to the next, each by itself', () => {
    const { glow, rows } = menu()
    light(glow, rows[0])
    light(glow, rows[1])
    expect(leaving()).toHaveLength(1)
    expect(glow.style.transform).toBe('translateY(32px)')
    expect(runs.filter((run) => run.on === glow && !run.cancelled)).toHaveLength(2)
  })

  it('stays as it is while it is on the same row', () => {
    const { glow, rows } = menu()
    light(glow, rows[0])
    const so = runs.length
    light(glow, rows[0])
    expect(runs).toHaveLength(so)
  })
})
