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

  it('follows a stream of lines at an even pace, in steps well under a line', () => {
    const r = rig()
    const follower = followEnd(r.box, r.inner)
    const steps: number[] = []
    // A 22 px line every 300 ms (Claude Code's pace, about 100 characters a line), for 6 s.
    for (let ms = 0; ms < 6000; ms += 16.7) {
      if (Math.floor(ms / 300) !== Math.floor((ms - 16.7) / 300)) r.grow(22)
      const before = r.top()
      r.frame()
      steps.push(r.top() - before)
    }
    follower.stop()
    // Past the first second the stream is steady.
    const steady = steps.slice(60)
    const mean = steady.reduce((a, b) => a + b, 0) / steady.length
    const sd = Math.sqrt(steady.reduce((a, b) => a + (b - mean) ** 2, 0) / steady.length)
    expect(Math.max(...steady)).toBeLessThan(3)
    // Eased to each new end, the view moved most of a line in a few frames and then stood
    // still: the step varied about as much as its mean (0.9 of it). Even, it varies little.
    expect(sd / mean).toBeLessThan(0.35)
    expect(steady.filter((step) => step === 0).length).toBe(0)
    // And it keeps near the end: within about a line.
    expect(r.end() - r.top()).toBeLessThan(30)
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
