// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followEnd, GREW, keepViews, MEASURED, shiftView, walks } from './follow'
import { REWRAPPED } from './place'
import { stalls } from './reveal-clock'

/** ResizeObservers the follower makes: run by the test, as the browser runs them after layout. */
const resized = new Set<() => void>()
/** Animation frames asked for: run by the test, one frame at a time. */
let frames: FrameRequestCallback[] = []
/** The number the first of them was given. */
let first = 1
let clock = 0

beforeEach(() => {
  resized.clear()
  frames = []
  clock = performance.now()
  walks.held = false
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly then: () => void) {
        resized.add(then)
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resized.delete(this.then)
      }
    },
  )
  vi.stubGlobal('requestAnimationFrame', (then: FrameRequestCallback) => {
    frames.push(then)
    return first + frames.length - 1
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames = frames.map((then, at) => (first + at === id ? () => {} : then))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A scroller of `view` px showing a column of `tall` px, as far as the follower reads one. */
function scroller(tall: number, view: number) {
  const box = document.createElement('div')
  const inner = document.createElement('div')
  box.append(inner)
  document.body.append(box)
  const size = { tall, view, top: 0 }
  Object.defineProperty(box, 'scrollHeight', { get: () => size.tall })
  Object.defineProperty(box, 'clientHeight', { get: () => size.view })
  Object.defineProperty(box, 'scrollTop', {
    get: () => size.top,
    set: (top: number) => {
      size.top = Math.max(0, Math.min(top, size.tall - size.view))
    },
  })
  return { box, inner, size }
}

const layout = () => {
  for (const then of resized) then()
}
const frame = () => {
  const now = frames
  first += frames.length
  frames = []
  clock += 16
  for (const then of now) then(clock)
}

describe('followEnd', () => {
  it('moves the view with a block that grows above the end, in the same frame', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    expect(size.top).toBe(500)
    const block = document.createElement('div')
    inner.append(block)
    block.dispatchEvent(new CustomEvent(GREW, { bubbles: true, detail: 16 }))
    size.tall += 16
    layout()
    // No frame has run yet: the view moved before the frame was drawn.
    expect(size.top).toBe(516)
    follower.stop()
  })

  it('moves the view as far as the chat box grew', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.view = 450
    layout()
    expect(size.top).toBe(550)
    follower.stop()
  })

  it('glides to new text near the end at most 20 px a frame', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 50
    layout()
    let was = size.top
    for (let i = 0; i < 60; i++) {
      frame()
      expect(size.top - was).toBeLessThanOrEqual(20.001)
      was = size.top
    }
    expect(size.top).toBe(550)
    follower.stop()
  })

  it('moves on evenly while lines arrive one after the other', () => {
    // The follower reads the same clock as these frames: started anew by the real one, its first
    // step after a rest would be several frames long.
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    const steps: number[] = []
    let was = size.top
    // A line of 23 px every 15 frames, as a fast answer has them.
    for (let i = 0; i < 90; i++) {
      if (i % 15 === 0) {
        size.tall += 23
        layout()
      }
      frame()
      steps.push(size.top - was)
      was = size.top
    }
    // From one frame to the next it never speeds up or slows down by more than a pixel and a half
    // (eased to each line alone, every line began with a step of 5 px).
    const change = steps.slice(1).map((step, i) => Math.abs(step - steps[i]!))
    expect(Math.max(...change)).toBeLessThan(1.5)
    expect(steps[0]).toBeLessThan(1.5)
    for (let i = 0; i < 30; i++) frame()
    expect(size.top).toBe(size.tall - size.view)
    follower.stop()
  })

  it('has walking blocks wait while it is far behind, and takes their share then', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 150
    layout()
    let was = size.top
    frame()
    expect(walks.held).toBe(true)
    expect(size.top - was).toBeLessThanOrEqual(20.001)
    was = size.top
    frame()
    expect(size.top - was).toBeGreaterThan(20)
    expect(size.top - was).toBeLessThanOrEqual(36.001)
    for (let i = 0; i < 60; i++) frame()
    expect(walks.held).toBe(false)
    follower.stop()
  })

  it('keeps following when text came in before its own scroll was reported', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    expect(size.top).toBe(500)
    // A long frame: 300 px of text laid out before the scroll event of its own last move came.
    size.tall += 300
    box.dispatchEvent(new Event('scroll'))
    layout()
    for (let i = 0; i < 120; i++) frame()
    expect(size.top).toBe(800)
    follower.stop()
  })

  it('goes on to the end when a line above what is in sight goes on the way there', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far: number[] = []
    const follower = followEnd(box, inner, (px) => far.push(px))
    // The last words of a fast answer came in, 400 px of them, and its turn ended: the running
    // line above them is gone, and the chat moved its view up by as much (KeepPlace.tsx).
    size.tall += 400
    layout()
    for (let i = 0; i < 4; i++) frame()
    // They turned the wheel down meanwhile, to be sure of seeing its end.
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    size.top += 40
    box.dispatchEvent(new Event('scroll'))
    size.tall -= 33
    shiftView(box, -33)
    layout()
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 120; i++) {
      frame()
      box.dispatchEvent(new Event('scroll'))
    }
    expect(size.top).toBe(867)
    expect(far.at(-1)).toBe(0)
    follower.stop()
  })

  it('lets go of the view that scrolls up by a hand it did not see', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far: number[] = []
    const follower = followEnd(box, inner, (px) => far.push(px))
    size.tall += 400
    layout()
    for (let i = 0; i < 4; i++) frame()
    // Page Up with the focus on the page, or the middle button: nothing reaches the chat but
    // the scroll itself.
    size.top -= 300
    const at = size.top
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 20; i++) {
      size.tall += 30
      layout()
      frame()
    }
    expect(size.top).toBe(at)
    expect(far.at(-1)).toBeGreaterThan(280)
    follower.stop()
  })

  it('goes on following when the box is taller for a moment and text comes in before that is told', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far: number[] = []
    const follower = followEnd(box, inner, (px) => far.push(px))
    size.tall += 400
    layout()
    while (size.top < 860) frame()
    // What was typed under the chat is gone: laid out between two frames, the box is taller, and
    // the browser pulls the view up to the end there is now.
    size.view += 116
    size.top = size.tall - size.view
    // An answer goes on before anybody hears of that scroll, or of the new height.
    size.tall += 107
    box.dispatchEvent(new Event('scroll'))
    // The box under the chat goes to its new height from the old one.
    size.view -= 116
    layout()
    keepViews()
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 120; i++) {
      size.tall += i < 30 ? 23 : 0
      layout()
      frame()
    }
    expect(size.top).toBe(size.tall - size.view)
    expect(Math.max(...far)).toBe(0)
    follower.stop()
  })

  it('lets go of the reader who scrolls up as the box gets taller', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 400
    layout()
    while (size.top < 860) frame()
    size.view += 116
    size.top -= 400
    const at = size.top
    box.dispatchEvent(new Event('scroll'))
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(at)
    follower.stop()
  })

  it('leaves the reader who just scrolled up there when a line above goes', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 400
    layout()
    for (let i = 0; i < 4; i++) frame()
    // Not heard yet as the turn ends.
    size.top -= 200
    size.tall -= 33
    shiftView(box, -33)
    const at = size.top
    box.dispatchEvent(new Event('scroll'))
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(at)
    follower.stop()
  })

  it('does not call the end far while it follows an answer faster than its glide', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far: number[] = []
    const follower = followEnd(box, inner, (px) => far.push(px))
    for (let i = 0; i < 40; i++) {
      size.tall += 60
      layout()
      frame()
      box.dispatchEvent(new Event('scroll'))
    }
    expect(size.tall - size.view - size.top).toBeGreaterThan(280)
    expect(Math.max(...far)).toBe(0)
    // Scrolled away from there, it is.
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    size.top -= 100
    box.dispatchEvent(new Event('scroll'))
    expect(far.at(-1)).toBeGreaterThan(380)
    follower.stop()
  })

  it('leaves the view to a hand on the scroll bar, however fast the answer comes', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 400
    layout()
    for (let i = 0; i < 4; i++) frame()
    box.dispatchEvent(new Event('pointerdown'))
    size.top -= 60
    const at = size.top
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 20; i++) frame()
    size.tall += 100
    layout()
    for (let i = 0; i < 20; i++) frame()
    expect(size.top).toBe(at)
    follower.stop()
  })

  it('follows again when the reader scrolls back to the end', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.top = 200
    box.dispatchEvent(new Event('scroll'))
    size.top = 500
    box.dispatchEvent(new Event('scroll'))
    size.tall += 30
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(530)
    follower.stop()
  })

  it('follows again once what was opened at the end is closed', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far: number[] = []
    const follower = followEnd(box, inner, (px) => far.push(px))
    follower.hold()
    // It opens over some frames, and closes over some: the view never moves for it.
    for (const tall of [1010, 1200, 3000]) {
      size.tall = tall
      layout()
      frame()
      frame()
      expect(size.top).toBe(500)
    }
    // Text that comes in meanwhile is far below, and that is said.
    expect(far.at(-1)).toBe(2000)
    for (const tall of [1200, 1020, 1000]) {
      size.tall = tall
      layout()
      frame()
      expect(size.top).toBe(500)
    }
    frame()
    frame()
    expect(far.at(-1)).toBe(0)
    size.tall += 30
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(530)
    follower.stop()
  })

  it('goes up from the end to what was opened, and follows again once that is closed', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    follower.hold(true)
    // The first step of the way up is no way from the end yet; what opens comes in meanwhile.
    size.top = 490
    box.dispatchEvent(new Event('scroll'))
    size.tall = 1600
    layout()
    for (let i = 0; i < 40; i++) frame()
    expect(size.top).toBe(490)
    // Closed again, the end is where the view is.
    size.tall = 990
    layout()
    for (let i = 0; i < 4; i++) frame()
    size.tall = 1010
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(510)
    follower.stop()
  })

  it('goes on following a chat that fits in the view after something was opened in it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const shut of [false, true]) {
        const { box, inner, size } = scroller(300, 500)
        const follower = followEnd(box, inner)
        // Nothing scrolls, neither as it opens nor as it is closed again.
        for (const tall of shut ? [420, 300] : [420]) {
          follower.hold(true)
          size.tall = tall
          layout()
          for (let i = 0; i < 4; i++) frame()
          vi.advanceTimersByTime(1000)
        }
        size.tall = 530
        layout()
        for (let i = 0; i < 60; i++) frame()
        expect(size.top, String(shut)).toBe(30)
        follower.stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays at the start of what was opened when that reaches past the view', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { box, inner, size } = scroller(300, 500)
      const follower = followEnd(box, inner)
      follower.hold(true)
      size.tall = 900
      layout()
      vi.advanceTimersByTime(1000)
      size.tall = 930
      layout()
      for (let i = 0; i < 60; i++) frame()
      expect(size.top).toBe(0)
      follower.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the reader where they went after coming back to the end from what was opened', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    follower.hold(true)
    size.top = 300
    box.dispatchEvent(new Event('scroll'))
    size.top = 500
    box.dispatchEvent(new Event('scroll'))
    // Up again by a little, and a line above folds away: that is no way back to the end.
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
    size.top = 460
    box.dispatchEvent(new Event('scroll'))
    size.tall = 990
    layout()
    for (let i = 0; i < 4; i++) frame()
    size.tall = 1020
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(460)
    follower.stop()
  })

  it('stays at the end when a card is measured at its shorter height before it walks there', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    // An answered question: 170 px shorter while it is measured, so the browser pulls the view
    // up, then as tall as before for the first frame of its walk.
    const card = document.createElement('div')
    inner.append(card)
    size.top = 330
    card.dispatchEvent(new Event(MEASURED, { bubbles: true }))
    expect(size.top).toBe(500)
    box.dispatchEvent(new Event('scroll'))
    layout()
    size.tall += 100
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(600)
    // The reader who scrolled up stays where they are.
    size.top = 200
    box.dispatchEvent(new Event('scroll'))
    card.dispatchEvent(new Event(MEASURED, { bubbles: true }))
    expect(size.top).toBe(200)
    follower.stop()
  })

  it('leaves the reader who scrolled up where they are', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.top = 200
    box.dispatchEvent(new Event('scroll'))
    inner.dispatchEvent(new CustomEvent(GREW, { bubbles: true, detail: 16 }))
    size.tall += 16
    size.view = 450
    layout()
    frame()
    expect(size.top).toBe(200)
    follower.stop()
  })

  it('lets go at the first turn of the wheel upwards, however little it moved yet', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 60
    layout()
    frame()
    const at = size.top
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    // A smooth scroll's first step: a pixel, less than the follower's own.
    size.top = at - 1
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 10; i++) frame()
    expect(size.top).toBe(at - 1)
    size.tall += 60
    layout()
    for (let i = 0; i < 10; i++) frame()
    expect(size.top).toBe(at - 1)
    // Scrolled back down to the end, it follows again.
    size.top = size.tall - size.view - 10
    box.dispatchEvent(new Event('scroll'))
    size.tall += 30
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(size.tall - size.view)
    follower.stop()
  })

  it('stays let go after a small step up, however long ago it was', () => {
    vi.useFakeTimers()
    try {
      const { box, inner, size } = scroller(1000, 500)
      const follower = followEnd(box, inner)
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      size.top -= 30
      box.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(1000)
      for (let i = 0; i < 10; i++) frame()
      expect(size.top).toBe(470)
      size.tall += 60
      layout()
      for (let i = 0; i < 10; i++) frame()
      expect(size.top).toBe(470)
      follower.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('follows again when the column got shorter up to the reader who had scrolled up', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    size.top = 400
    box.dispatchEvent(new Event('scroll'))
    // A turn's work folds up: the browser puts the view at the new end, above where it was.
    size.tall = 850
    size.top = 350
    box.dispatchEvent(new Event('scroll'))
    layout()
    size.tall += 60
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(410)
    follower.stop()
  })

  it('goes on following when what is under it was small for a moment', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    // The chat box is emptied: laid out 100 px smaller, the browser pulls the view up, and the box
    // is drawn at its old height again, from where it glides.
    size.top = 400
    keepViews()
    box.dispatchEvent(new Event('scroll'))
    expect(size.top).toBe(500)
    size.tall += 60
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(560)
    // Not one the reader scrolled up in.
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    size.top = 300
    box.dispatchEvent(new Event('scroll'))
    keepViews()
    expect(size.top).toBe(300)
    follower.stop()
  })

  it('stays where the wheel went when it hears of it only after the scroll', () => {
    vi.useFakeTimers()
    try {
      const { box, inner, size } = scroller(1000, 500)
      const follower = followEnd(box, inner)
      size.top = 210
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 }))
      box.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(1000)
      size.tall += 60
      layout()
      for (let i = 0; i < 10; i++) frame()
      expect(size.top).toBe(210)
      follower.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes on following when a turn of the wheel upwards moved nothing', () => {
    vi.useFakeTimers()
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    vi.advanceTimersByTime(300)
    vi.useRealTimers()
    size.tall += 30
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(530)
    follower.stop()
  })

  it('keeps following while the wheel turns a long output inside the chat', () => {
    const { box, inner, size } = scroller(1000, 500)
    const output = document.createElement('div')
    output.style.overflowY = 'auto'
    inner.append(output)
    output.scrollTop = 40
    const follower = followEnd(box, inner)
    output.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
    size.tall += 30
    layout()
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(530)
    follower.stop()
  })

  it('says how far the end is as an answer grows below the reader who scrolled up', () => {
    const { box, inner, size } = scroller(1000, 500)
    const far = vi.fn()
    const follower = followEnd(box, inner, far)
    size.top = 400
    box.dispatchEvent(new Event('scroll'))
    expect(far).toHaveBeenLastCalledWith(100)
    size.tall = 1600
    layout()
    expect(size.top).toBe(400)
    expect(far).toHaveBeenLastCalledWith(700)
    // Its tab goes out of sight: nothing is laid out there, so nothing is said.
    size.tall = size.view = 0
    layout()
    expect(far).toHaveBeenLastCalledWith(700)
    follower.stop()
  })

  it('jumps to the end of what was laid out while the window did not draw', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 40
    layout()
    frame()
    expect(size.top).toBeLessThan(540)
    // The window stops drawing for 6.4 s; 631 px are laid out meanwhile.
    clock += 6400
    size.tall += 631
    frame()
    expect(size.top).toBe(size.tall - size.view)
    follower.stop()
  })

  it('jumps to the end when the reveal clock came back from a stall', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    stalls.at = performance.now()
    size.tall += 631
    layout()
    expect(size.top).toBe(1131)
    stalls.at = Number.NEGATIVE_INFINITY
    follower.stop()
  })

  it('jumps when more than the box shows was laid out at once while following', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 800
    layout()
    expect(size.top).toBe(1300)
    // More text is laid out before the scroll event of that jump comes: still following.
    size.tall += 300
    box.dispatchEvent(new Event('scroll'))
    for (let i = 0; i < 60; i++) frame()
    expect(size.top).toBe(1600)
    follower.stop()
  })

  it('leaves room for a walking block in the first frame behind a chunk of text', () => {
    const { box, inner, size } = scroller(1000, 500)
    const follower = followEnd(box, inner)
    size.tall += 250
    layout()
    const was = size.top
    frame()
    expect(size.top - was).toBeLessThanOrEqual(23.001)
    follower.stop()
  })

  it('is at the end as soon when only every third frame is drawn', () => {
    const { box, inner, size } = scroller(8000, 500)
    const follower = followEnd(box, inner)
    size.top = 0
    box.dispatchEvent(new Event('scroll'))
    follower.toEnd(true)
    for (let i = 0; i < 22; i++) {
      clock += 32
      frame()
    }
    expect(size.top).toBeGreaterThan(7490)
    follower.stop()
  })

  it('goes to the end at the old pace when sent there', () => {
    const { box, inner, size } = scroller(5000, 500)
    const follower = followEnd(box, inner)
    size.top = 0
    box.dispatchEvent(new Event('scroll'))
    follower.toEnd(true)
    frame()
    expect(size.top).toBeGreaterThan(500)
    follower.stop()
  })
})

/** A chat of ten messages of two paragraphs each: at `width` px its words need as many lines as
    they do there. What it measures is what it would be laid out as; the browser holds the view
    inside it, as it does. */
function wrapped(width: number) {
  const box = document.createElement('div')
  const inner = document.createElement('div')
  box.append(inner)
  document.body.append(box)
  const size = { width, view: 500, top: 0 }
  const long = (words: number) => Math.ceil(words / size.width) * 20
  const rows = Array.from({ length: 10 }, (_, i) => {
    const turn = document.createElement('div')
    turn.dataset['turn'] = `turn ${i}`
    const row = document.createElement('section')
    row.dataset['item'] = `item ${i}`
    const texts = [6000 + i * 700, 9000 - i * 500].map((words) => {
      const text = document.createElement('p')
      text.dataset['words'] = String(words)
      return text
    })
    row.append(...texts)
    turn.append(row)
    inner.append(turn)
    return { turn, row, texts }
  })
  const heightOf = (el: HTMLElement) =>
    [...el.querySelectorAll('p')].reduce((sum, p) => sum + long(Number(p.dataset['words'])), 0)
  const tall = () => heightOf(inner)
  const most = () => Math.max(0, tall() - size.view)
  Object.defineProperty(box, 'scrollHeight', { get: tall })
  Object.defineProperty(box, 'clientHeight', { get: () => size.view })
  Object.defineProperty(inner, 'clientWidth', { get: () => size.width })
  Object.defineProperty(box, 'scrollTop', {
    get: () => Math.min(size.top, most()),
    set: (top: number) => {
      size.top = Math.max(0, Math.min(top, most()))
    },
  })
  box.getBoundingClientRect = () => new DOMRect(0, 0, size.width, size.view)
  const put = (el: HTMLElement, before: () => number, height: () => number) => {
    el.getBoundingClientRect = () => new DOMRect(0, before() - box.scrollTop, size.width, height())
    el.getClientRects = () => [el.getBoundingClientRect()] as unknown as DOMRectList
  }
  const place = ({ turn, row, texts }: (typeof rows)[number], i: number) => {
    const above = () => rows.slice(0, i).reduce((sum, one) => sum + heightOf(one.row), 0)
    // The box a turn's rows sit in is none in the layout.
    turn.getClientRects = () => [] as unknown as DOMRectList
    put(row, above, () => heightOf(row))
    const first = texts[0]!
    const second = texts[1]!
    const one = () => long(Number(first.dataset['words']))
    put(first, above, one)
    put(
      second,
      () => above() + one(),
      () => long(Number(second.dataset['words'])),
    )
  }
  rows.forEach(place)
  /** The message at the view's top, and how much of it is above that. */
  const top = () => {
    const at = rows.find(({ row }) => row.getBoundingClientRect().bottom > 0)!
    const text = at.texts.find((one) => one.getBoundingClientRect().bottom > 0)!
    const { top: from, height } = text.getBoundingClientRect()
    return { item: at.row.dataset['item'], text: at.texts.indexOf(text), above: -from / height }
  }
  const scroll = (to: number) => {
    box.scrollTop = to
    box.dispatchEvent(new Event('scroll'))
  }
  return { box, inner, size, rows, top, scroll, most, place }
}

describe('a chat laid out for another width', () => {
  it('stays at its end, whether the browser tells of the scroll or of the new size first', () => {
    for (const told of ['size', 'scroll']) {
      const { box, inner, size, most } = wrapped(700)
      const follower = followEnd(box, inner)
      for (const width of [400, 46, 700, 300, 900]) {
        size.width = width
        // Narrower, the end is far below; wider, the browser pulls the view up to the new one.
        if (told === 'scroll') box.dispatchEvent(new Event('scroll'))
        layout()
        expect(box.scrollTop, `${told}, ${width} px`).toBe(most())
        box.dispatchEvent(new Event('scroll'))
      }
      follower.toEnd()
      expect(box.scrollTop).toBe(most())
      follower.stop()
    }
  })

  it('keeps the message at the top of the view, and is where it began at the first width', () => {
    const { box, inner, size, top, scroll } = wrapped(700)
    const follower = followEnd(box, inner)
    scroll(1090)
    const began = box.scrollTop
    const was = top()
    expect(was.above).toBeGreaterThan(0)
    for (const width of [640, 560, 420, 46, 420, 900, 1400, 700]) {
      size.width = width
      layout()
      box.dispatchEvent(new Event('scroll'))
      const now = top()
      expect([now.item, now.text], `${width} px`).toEqual([was.item, was.text])
      expect(now.above, `${width} px`).toBeCloseTo(was.above, 1)
    }
    expect(Math.abs(box.scrollTop - began)).toBeLessThan(2)
    follower.stop()
  })

  it('comes back from the end of a wider column to the message that was at the top', () => {
    const { box, inner, size, top, scroll, most } = wrapped(700)
    const follower = followEnd(box, inner)
    scroll(most() - 120)
    const was = top()
    // All that is under it fits the view there.
    size.width = 1400
    layout()
    box.dispatchEvent(new Event('scroll'))
    expect(box.scrollTop).toBe(most())
    size.width = 700
    layout()
    expect(top().item).toBe(was.item)
    expect(top().above).toBeCloseTo(was.above, 1)
    follower.stop()
  })

  it('finds the message again when it is drawn anew meanwhile', () => {
    const { box, inner, size, rows, top, scroll, place } = wrapped(700)
    const follower = followEnd(box, inner)
    scroll(1090)
    const was = top()
    const at = rows.findIndex(({ row }) => row.dataset['item'] === was.item)
    const old = rows[at]!
    const row = old.row.cloneNode(true) as HTMLElement
    old.row.replaceWith(row)
    rows[at] = { turn: old.turn, row, texts: [...row.querySelectorAll('p')] }
    place(rows[at], at)
    size.width = 420
    layout()
    expect(top()).toMatchObject({ item: was.item, text: was.text })
    follower.stop()
  })

  it('has the turn window draw what is on the screen now', () => {
    const { box, inner, size } = wrapped(700)
    const told = vi.fn()
    box.addEventListener(REWRAPPED, told)
    const follower = followEnd(box, inner)
    layout()
    expect(told).not.toHaveBeenCalled()
    size.width = 420
    layout()
    expect(told).toHaveBeenCalledTimes(1)
    follower.stop()
  })

  it('is not left where a wider layout of a moment pulled it to', () => {
    const { box, inner, size, scroll, most } = wrapped(700)
    const follower = followEnd(box, inner)
    // The shell measures where the sidebar goes as the window is dragged: laid out wider in
    // between, then as wide as before, and only the scroll of it is heard.
    const measure = () => {
      window.dispatchEvent(new Event('resize'))
      size.width = 1400
      box.scrollTop = most()
      size.width = 700
      expect(most() - box.scrollTop).toBeGreaterThan(48)
      box.dispatchEvent(new Event('scroll'))
    }
    measure()
    expect(box.scrollTop).toBe(most())
    // The reader takes it up from there, in the same moment.
    box.dispatchEvent(new Event('pointerdown'))
    scroll(1090)
    expect(box.scrollTop).toBe(1090)
    measure()
    expect(box.scrollTop).toBe(1090)
    follower.stop()
  })

  it('keeps the message at the top where something was opened at the end', () => {
    const { box, inner, size, rows, top } = wrapped(700)
    const follower = followEnd(box, inner)
    follower.hold()
    // A turn's work opens under the line that was pressed: the view does not move for it.
    const began = box.scrollTop
    rows.at(-1)!.texts[1]!.dataset['words'] = '60000'
    layout()
    expect(box.scrollTop).toBe(began)
    const was = top()
    for (const width of [420, 1000, 700]) {
      size.width = width
      layout()
      box.dispatchEvent(new Event('scroll'))
      expect(top(), `${width} px`).toMatchObject({ item: was.item, text: was.text })
      expect(top().above, `${width} px`).toBeCloseTo(was.above, 1)
    }
    follower.stop()
  })

  it('goes where it is sent right after, not back', () => {
    const { box, inner, size, scroll } = wrapped(700)
    const follower = followEnd(box, inner)
    scroll(1090)
    size.width = 420
    layout()
    follower.hold()
    box.scrollTop = 200
    layout()
    expect(box.scrollTop).toBe(200)
    follower.stop()
  })
})
