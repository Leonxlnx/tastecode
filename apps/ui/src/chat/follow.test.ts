// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../pages/motion', () => ({ reducedMotion: () => false }))
const { followEnd } = await import('./follow')

/** A scroll box whose content height the test sets; frames and resizes run by hand. */
function rig() {
  let height = 1000
  let top = 0
  const box = document.createElement('div')
  const inner = document.createElement('div')
  box.append(inner)
  document.body.append(box)
  Object.defineProperty(box, 'clientHeight', { get: () => 500 })
  Object.defineProperty(box, 'scrollHeight', { get: () => height })
  Object.defineProperty(box, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, height - 500))
    },
  })
  let now = 0
  let queued: Array<(t: number) => void> = []
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
    queued.push(cb)
    return queued.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    queued = []
  })
  const resized: Array<() => void> = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resized.push(cb)
      }
      observe() {}
      disconnect() {}
    },
  )
  const frame = (dt = 16.7) => {
    now += dt
    const run = queued
    queued = []
    for (const cb of run) cb(now)
  }
  const grow = (px: number) => {
    height += px
    for (const cb of resized) cb()
  }
  return { box, inner, frame, grow, top: () => top, end: () => height - 500 }
}

describe('followEnd', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reaches each new line before the reveal can, in even steps well under a line', () => {
    const r = rig()
    const follower = followEnd(r.box, r.inner)
    const steps: number[] = []
    const behind: number[] = []
    // A 22 px line every 300 ms (Claude Code's pace, about 100 characters a line), for 6 s.
    let grown = -Infinity
    for (let ms = 0; ms < 6000; ms += 16.7) {
      if (Math.floor(ms / 300) !== Math.floor((ms - 16.7) / 300)) {
        r.grow(22)
        grown = ms
      }
      const before = r.top()
      r.frame()
      steps.push(r.top() - before)
      // The reveal shows a line's first words 100 ms after it is laid out at the earliest.
      if (ms - grown >= 100) behind.push(r.end() - r.top())
    }
    follower.stop()
    const steady = steps.slice(60)
    // Eased to each new end, the view moved up to 8 px in one frame.
    expect(Math.max(...steady)).toBeLessThan(6)
    // And by the time a line can show, it is in view: eased, 5 px of it were still below.
    expect(Math.max(...behind)).toBeLessThan(0.5)
  })

  it('reaches a block that shows at once (a table row, a visual) in proportion to its height', () => {
    const r = rig()
    const follower = followEnd(r.box, r.inner)
    r.grow(76)
    for (let i = 0; i < 6; i++) r.frame()
    // 100 ms later it is in view.
    expect(r.end() - r.top()).toBeLessThan(0.5)
    follower.stop()
  })
  it('lets go when the wheel turns up, and stays put while the column grows', () => {
    const r = rig()
    const follower = followEnd(r.box, r.inner)
    r.grow(22)
    r.frame()
    r.box.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }))
    const held = r.top()
    for (let i = 0; i < 30; i++) {
      if (i % 10 === 0) r.grow(22)
      r.frame()
    }
    expect(r.top()).toBe(held)
    follower.stop()
  })

  it('catches up a sent message quickly', () => {
    const r = rig()
    const follower = followEnd(r.box, r.inner)
    r.grow(400)
    follower.toEnd(true)
    for (let i = 0; i < 30; i++) r.frame()
    expect(r.end() - r.top()).toBeLessThan(1)
    follower.stop()
  })
})
