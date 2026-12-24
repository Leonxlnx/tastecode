// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  REVEAL_FRESH,
  REVEAL_PENDING_ATTRIBUTE,
  REVEAL_VEIL,
  createRevealClock,
  stalls,
  textLength,
} from './reveal-clock'
import { fakeRevealEnvironment as fakeEnvironment, visibleText } from './reveal-clock.fixture'

function liveRoot() {
  const root = document.createElement('div')
  const paragraph = document.createElement('p')
  const text = document.createTextNode('')
  paragraph.append(text)
  root.append(paragraph)
  document.body.append(root)
  return { root, paragraph, text }
}

/** Characters of text before (node, offset). */
function offsetOf(root: HTMLElement, node: Node, offset: number): number {
  if (node === root) return 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let count = 0
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (text === node) return count + offset
    count += (text as Text).length
  }
  return count
}

const prose = (length: number) =>
  'The handler records the event before it charges the card again. '
    .repeat(Math.ceil(length / 64))
    .slice(0, length)

describe('reveal clock', () => {
  it('reveals bursts on every frame instead of in jumps', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const source = prose(300)
    const shown: number[] = []
    let sent = 0
    for (let frame = 0; frame < 160; frame += 1) {
      // Six bursts of 50 characters, about 120 ms apart.
      if (sent < 300 && frame % 8 === 0) {
        text.appendData(source.slice(sent, sent + 50))
        cursor.appended(50)
        sent += 50
      }
      fake.frame(15)
      shown.push(visibleText(root, fake.ranges()).length)
    }

    expect(shown.at(-1)).toBe(300)
    const end = shown.indexOf(300)
    const steps = shown.slice(1, end + 1).map((value, index) => value - shown[index]!)
    // Past the first frames of the ease-in, the edge moves on every frame.
    expect(steps.slice(3).every((step) => step >= 1)).toBe(true)
    // An even pace: about 6 characters a frame, never a jump.
    expect(Math.max(...steps)).toBeLessThanOrEqual(9)
    // The last step is whatever was left.
    const even = steps.slice(0, -1)
    const changes = even.slice(1).map((step, index) => Math.abs(step - even[index]!))
    expect(Math.max(...changes)).toBeLessThanOrEqual(3)
    expect(visibleText(root, fake.ranges())).toBe(source)
  })

  it('trails a steady provider by about 100 ms and never past 200 ms', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const arrivedAt: number[] = []
    const lags: number[] = []
    for (let frame = 0; frame < 240; frame += 1) {
      if (frame < 200) {
        text.appendData('words ')
        cursor.appended(6)
        for (let k = 0; k < 6; k += 1) arrivedAt.push(fake.time)
      }
      fake.frame(16)
      const visible = visibleText(root, fake.ranges()).length
      while (lags.length < visible) lags.push(fake.time - arrivedAt[lags.length]!)
    }

    lags.sort((a, b) => a - b)
    const median = lags[Math.floor(lags.length / 2)]!
    expect(median).toBeGreaterThanOrEqual(50)
    expect(median).toBeLessThanOrEqual(130)
    expect(lags.at(-1)).toBeLessThanOrEqual(200)
  })

  it('never shows text much later than 180 ms after it arrived', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const arrivedAt: number[] = []
    const lags: number[] = []
    for (let frame = 0; frame < 300; frame += 1) {
      // A provider that sends 120 characters every 400 ms.
      if (frame % 25 === 0 && frame < 250) {
        text.appendData(prose(120))
        cursor.appended(120)
        for (let k = 0; k < 120; k += 1) arrivedAt.push(fake.time)
      }
      fake.frame(16)
      const visible = visibleText(root, fake.ranges()).length
      while (lags.length < visible) lags.push(fake.time - arrivedAt[lags.length]!)
    }

    expect(lags).toHaveLength(1200)
    expect(Math.max(...lags)).toBeLessThanOrEqual(200)
  })

  it('catches up over several frames after a stalled frame instead of in one jump', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const steps: number[] = []
    let shown = 0
    for (let frame = 0; frame < 200; frame += 1) {
      if (frame < 160 && frame % 2 === 0) {
        text.appendData('words ')
        cursor.appended(6)
      }
      // The main thread stalls for about 100 ms twice.
      fake.frame(frame === 60 || frame === 120 ? 104 : 8)
      const visible = visibleText(root, fake.ranges()).length
      steps.push(visible - shown)
      shown = visible
    }

    // At about 3 characters a frame, a stall used to show 30-40 at once and
    // then left the edge alternating between 6 and 0.
    expect(Math.max(...steps.slice(20))).toBeLessThanOrEqual(16)
    expect(steps.slice(20, 160).every((step) => step > 0)).toBe(true)
    expect(shown).toBe(480)
  })

  it('tells when it came back from a window that stopped drawing for seconds', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    stalls.at = Number.NEGATIVE_INFINITY
    text.appendData(prose(3000))
    cursor.appended(3000)
    fake.frame(16)
    fake.frame(300)
    // A long frame of a slow machine is not a stall.
    expect(stalls.at).toBe(Number.NEGATIVE_INFINITY)
    fake.frame(6400)
    expect(stalls.at).toBe(fake.time)
    // What arrived is shown at once, and so is what arrives right after.
    expect(visibleText(root, fake.ranges())).toHaveLength(3000)
    text.appendData(prose(500))
    cursor.appended(500)
    expect(visibleText(root, fake.ranges())).toHaveLength(3500)
    stalls.at = Number.NEGATIVE_INFINITY
  })

  it('drains a finished reply within 250 ms and reports it once', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    for (let frame = 0; frame < 40; frame += 1) {
      text.appendData('steady ')
      cursor.appended(7)
      fake.frame(16)
    }
    expect(visibleText(root, fake.ranges()).length).toBeLessThan(280)

    cursor.finish()
    const finishedAt = fake.time
    while (fake.pendingFrames() > 0 && fake.time - finishedAt < 1000) fake.frame(16)

    expect(onDrained).toHaveBeenCalledOnce()
    expect(fake.time - finishedAt).toBeLessThanOrEqual(250)
    expect(fake.ranges()).toHaveLength(0)
    expect(visibleText(root, fake.ranges())).toBe(root.textContent)
    cursor.finish()
    expect(onDrained).toHaveBeenCalledOnce()
  })

  it('reports a finished reply with nothing left at once', () => {
    const fake = fakeEnvironment()
    const { root } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    cursor.finish()
    expect(onDrained).toHaveBeenCalledOnce()
    expect(fake.pendingFrames()).toBe(0)
  })

  it('drains on a timer when no frames come', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    text.appendData(prose(200))
    cursor.appended(200)
    cursor.finish()
    fake.wait(999)
    expect(onDrained).not.toHaveBeenCalled()
    fake.wait(1)
    expect(onDrained).toHaveBeenCalledOnce()
    expect(fake.ranges()).toHaveLength(0)
  })

  it('jumps close to the end of a huge burst instead of crawling through it', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    for (let frame = 0; frame < 30; frame += 1) {
      text.appendData('steady ')
      cursor.appended(7)
      fake.frame(16)
    }
    text.appendData('x'.repeat(20_000))
    cursor.appended(20_000)
    fake.frame(16)

    expect(visibleText(root, fake.ranges()).length).toBeGreaterThan(20_000 + 210 - 120)
  })

  it('covers text appended past the veil before the next frame', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(100))
    cursor.appended(100)
    fake.frame(16)

    const next = document.createElement('p')
    const added = 'A new paragraph.'
    next.textContent = added
    root.append(next)
    cursor.appended(added.length)

    const [veil] = fake.ranges()
    expect(veil?.endContainer).toBe(root)
    expect(veil?.endOffset).toBe(root.childNodes.length)
    expect(visibleText(root, fake.ranges())).not.toContain('A new')
  })

  it('keeps its ranges when text lands inside the veil', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(100))
    cursor.appended(100)
    fake.frame(16)
    const [veil] = fake.ranges()
    const created = vi.spyOn(fake.env, 'createRange')

    // Inside the last block, which the veil already covers to the root's end.
    text.appendData(' and then some')
    cursor.appended(14)
    // Markup the parser holds back.
    cursor.appended(0)

    expect(created).not.toHaveBeenCalled()
    expect(fake.ranges()).toHaveLength(1)
    expect(fake.ranges()[0]).toBe(veil)
    expect(visibleText(root, fake.ranges())).not.toContain('then some')
  })

  it('walks into nodes appended after it and skips code block labels', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    text.appendData('Run this:')
    cursor.appended(9)
    const block = document.createElement('div')
    const header = document.createElement('div')
    const code = document.createElement('code')
    block.className = 'yl-md__code'
    header.className = 'f-code-bar'
    header.textContent = 'ts'
    block.append(header, code)
    root.append(block)
    code.append('const ready = true')
    cursor.appended(18)
    cursor.finish()
    for (let frame = 0; frame < 60 && !onDrained.mock.calls.length; frame += 1) fake.frame(16)

    expect(onDrained).toHaveBeenCalledOnce()
    expect(fake.ranges()).toHaveLength(0)
    expect(visibleText(root, fake.ranges())).toBe('Run this:tsconst ready = true')
  })

  it('finds its place again by count when the text it stood in was drawn again', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData('Run this:')
    const block = document.createElement('div')
    const bar = document.createElement('span')
    bar.className = 'f-code-bar'
    bar.textContent = 'TypeScript Copy'
    const code = document.createElement('code')
    const lines = ['const a = 1\n', 'const b = 2\n', 'const c = 3\n']
    const groups = lines.map((line) => {
      const group = document.createElement('span')
      group.append(line)
      code.append(group)
      return group
    })
    block.append(code, bar)
    root.append(block)
    cursor.appended(9 + 36)
    for (let frame = 0; frame < 6; frame += 1) fake.frame(16)
    const before = visibleText(root, fake.ranges())
    expect(before.length).toBeGreaterThan(9)
    expect(before.length).toBeLessThan(45)
    // The lines are drawn again (coloured): new nodes, the same text.
    groups.forEach((group, i) => {
      group.replaceChildren()
      const kind = document.createElement('span')
      kind.append('const')
      group.append(kind, lines[i]!.slice(5))
    })
    cursor.changed()
    expect(visibleText(root, fake.ranges())).toBe(before)
    for (let frame = 0; frame < 60; frame += 1) fake.frame(16)
    expect(visibleText(root, fake.ranges())).toBe(`Run this:${lines.join('')}TypeScript Copy`)
  })

  it('never splits a surrogate pair', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData('😀'.repeat(40))
    cursor.appended(80)
    for (let frame = 0; frame < 40; frame += 1) {
      fake.frame(7)
      const [veil] = fake.ranges()
      if (veil?.startContainer === text) expect(veil.startOffset % 2).toBe(0)
    }
  })

  it('shows everything at once on reset', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(200))
    cursor.appended(200)
    fake.frame(16)
    expect(fake.ranges()).toHaveLength(1)

    cursor.reset()
    expect(fake.ranges()).toHaveLength(0)
    text.appendData(' more')
    cursor.appended(5)
    expect(visibleText(root, fake.ranges())).toBe(prose(200))
  })

  it('stops veiling when motion is no longer allowed', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    text.appendData(prose(200))
    cursor.appended(200)
    cursor.finish()
    fake.setMotion(false)

    expect(fake.ranges()).toHaveLength(0)
    expect(onDrained).toHaveBeenCalledOnce()
    text.appendData(' later')
    cursor.appended(6)
    expect(fake.ranges()).toHaveLength(0)
  })

  it('shows text as it lands under reduced motion or without the API', () => {
    const reduced = fakeEnvironment()
    reduced.setMotion(false)
    const { root, text } = liveRoot()
    const clock = createRevealClock(reduced.env)
    expect(clock.enabled()).toBe(false)
    const cursor = clock.attach(root)
    text.appendData('Hello')
    cursor.appended(5)
    expect(reduced.ranges()).toHaveLength(0)
    expect(reduced.pendingFrames()).toBe(0)

    const missing = fakeEnvironment()
    missing.removeApi()
    const inert = createRevealClock(missing.env)
    const onDrained = vi.fn()
    const none = inert.attach(root, { onDrained })
    expect(inert.enabled()).toBe(false)
    expect(none.tracking).toBe(false)
    none.appended(5)
    none.finish()
    expect(onDrained).toHaveBeenCalledOnce()
    expect(missing.pendingFrames()).toBe(0)
  })

  it('removes its veil when disposed', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(100))
    cursor.appended(100)
    expect(fake.ranges()).toHaveLength(1)
    cursor.dispose()
    expect(fake.ranges()).toHaveLength(0)
    fake.frame(16)
    expect(fake.pendingFrames()).toBe(0)
  })
})

describe('reveal clock leading edge', () => {
  it('fades the last characters in through three contiguous bands', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const widths: number[] = []
    for (let frame = 0; frame < 120; frame += 1) {
      text.appendData('words ')
      cursor.appended(6)
      fake.frame(16)
      if (frame < 40) continue
      const [veil] = fake.ranges()
      const bands = REVEAL_FRESH.map((name) => fake.ranges(name)[0])
      expect(veil).toBeDefined()
      expect(bands.every(Boolean)).toBe(true)
      const [nearest, middle, farthest] = bands as [AbstractRange, AbstractRange, AbstractRange]
      // Each band ends where the next one nearer the edge starts.
      expect([nearest.endContainer, nearest.endOffset]).toEqual([
        veil!.startContainer,
        veil!.startOffset,
      ])
      expect([middle.endContainer, middle.endOffset]).toEqual([
        nearest.startContainer,
        nearest.startOffset,
      ])
      expect([farthest.endContainer, farthest.endOffset]).toEqual([
        middle.startContainer,
        middle.startOffset,
      ])
      widths.push(
        offsetOf(root, veil!.startContainer, veil!.startOffset) -
          offsetOf(root, farthest.startContainer, farthest.startOffset),
      )
    }
    widths.sort((a, b) => a - b)
    const median = widths[Math.floor(widths.length / 2)]!
    // About 12 characters at this speed (375 per second).
    expect(median).toBeGreaterThanOrEqual(8)
    expect(median).toBeLessThanOrEqual(16)
  })

  it('lets the bands close once the edge stops, and drains only then', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const onDrained = vi.fn()
    const cursor = createRevealClock(fake.env).attach(root, { onDrained })
    for (let frame = 0; frame < 30; frame += 1) {
      text.appendData('words ')
      cursor.appended(6)
      fake.frame(16)
    }
    cursor.finish()
    let shownAt: number | undefined
    while (fake.pendingFrames() > 0 && fake.time < 5000) {
      fake.frame(16)
      if (shownAt === undefined && fake.ranges().length === 0) shownAt = fake.time
      if (fake.pendingFrames() > 0) expect(onDrained).not.toHaveBeenCalled()
    }

    expect(onDrained).toHaveBeenCalledOnce()
    for (const name of REVEAL_FRESH) expect(fake.ranges(name)).toHaveLength(0)
    // The last characters finish fading within the longest ramp.
    expect(fake.time - shownAt!).toBeLessThanOrEqual(110 + 16)
  })

  it('keeps the fading edge compact while text catches up quickly', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const widths: number[] = []
    for (let frame = 0; frame < 80; frame += 1) {
      // 40 characters a frame: the edge runs at more than 2 characters a millisecond.
      text.appendData(prose(40))
      cursor.appended(40)
      fake.frame(16)
      if (frame < 20) continue
      const [veil] = fake.ranges()
      const farthest = fake.ranges(REVEAL_FRESH[2])[0]
      if (!veil || !farthest) continue
      widths.push(
        offsetOf(root, veil.startContainer, veil.startOffset) -
          offsetOf(root, farthest.startContainer, farthest.startOffset),
      )
    }
    expect(widths.length).toBeGreaterThan(40)
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(12)
    expect(Math.max(...widths)).toBeLessThanOrEqual(18)
  })

  it('replaces a range only when its boundaries moved', () => {
    const fake = fakeEnvironment()
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    const names = [REVEAL_VEIL, ...REVEAL_FRESH]
    const same = (a: AbstractRange, b: AbstractRange) =>
      a.startContainer === b.startContainer &&
      a.startOffset === b.startOffset &&
      a.endContainer === b.endContainer &&
      a.endOffset === b.endOffset
    let previous = names.map((name) => fake.ranges(name)[0])
    let unchangedButReplaced = 0
    let partial = 0
    for (let frame = 0; frame < 120; frame += 1) {
      // About 80 characters a second: the edge and the band starts move on
      // different frames.
      if (frame % 4 === 0) {
        text.appendData('word ')
        cursor.appended(5)
      }
      fake.frame(16)
      const current = names.map((name) => fake.ranges(name)[0])
      let kept = 0
      let replaced = 0
      current.forEach((range, index) => {
        const before = previous[index]
        if (!range || !before) return
        if (range === before) kept += 1
        else {
          replaced += 1
          if (same(range, before)) unchangedButReplaced += 1
        }
      })
      if (kept > 0 && replaced > 0) partial += 1
      previous = current
    }

    expect(unchangedButReplaced).toBe(0)
    expect(partial).toBeGreaterThan(0)
  })

  it('draws no bands where nothing is veiled', () => {
    const fake = fakeEnvironment()
    fake.setMotion(false)
    const { root, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(100))
    cursor.appended(100)
    fake.frame(16)
    for (const name of REVEAL_FRESH) expect(fake.ranges(name)).toHaveLength(0)
  })
})

describe('reveal clock held boxes', () => {
  it('shows a held box only once the edge reaches its text', () => {
    const fake = fakeEnvironment()
    const { root, paragraph, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData('Run the tests with ')
    const code = document.createElement('code')
    paragraph.append(code)
    cursor.holdBox(code)
    code.append('pnpm test')
    cursor.appended(19 + 9)
    expect(code.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(true)

    while (fake.pendingFrames() > 0) {
      fake.frame(16)
      const shown = visibleText(root, fake.ranges()).length
      // Held while the edge is in the prose before it, shown from its first character.
      if (shown <= 19) expect(code.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(true)
      if (shown > 19) expect(code.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(false)
    }
    expect(visibleText(root, fake.ranges())).toBe('Run the tests with pnpm test')
  })

  it('lets every held box go when everything shows, and holds none without motion', () => {
    const fake = fakeEnvironment()
    const { root, paragraph, text } = liveRoot()
    const cursor = createRevealClock(fake.env).attach(root)
    text.appendData(prose(100))
    const code = document.createElement('code')
    code.append('later')
    paragraph.append(code)
    cursor.holdBox(code)
    cursor.appended(105)
    cursor.reset()
    expect(code.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(false)

    fake.setMotion(false)
    const another = document.createElement('code')
    paragraph.append(another)
    cursor.holdBox(another)
    expect(another.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(false)
  })
})

describe('reveal clock positions once the DOM is drawn again', () => {
  const text = (node: Node) => !node.parentElement?.closest('.f-code-bar')

  /** Characters of shown text before (node, offset), code block labels skipped. */
  function countOf(root: HTMLElement, node: Node, offset: number): number {
    if (node === root) return 0
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let count = 0
    for (let one = walker.nextNode(); one; one = walker.nextNode()) {
      if (!text(one)) continue
      if (one === node) return count + offset
      count += (one as Text).length
    }
    throw new Error('not in the root')
  }

  /** Where a walk from the root's start stops `count` characters in. */
  function placeOf(root: HTMLElement, count: number): [Node, number] {
    if (count === 0) return [root, 0]
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let seen = 0
    for (let one = walker.nextNode(); one; one = walker.nextNode()) {
      const length = (one as Text).length
      if (!text(one) || length === 0) continue
      if (seen + length >= count) return [one, count - seen]
      seen += length
    }
    throw new Error('past the end')
  }

  /** The reply drawn anew, every node replaced (as a painted code block is), in pieces of a
      size that changes with `turn`, after a code block's label. */
  function draw(root: HTMLElement, shown: string, turn: number) {
    const size = 3 + (turn % 5)
    const code = document.createElement('code')
    for (let at = 0; at < shown.length; at += size) {
      const piece = document.createElement('span')
      piece.textContent = shown.slice(at, at + size)
      code.append(piece)
    }
    const pre = document.createElement('pre')
    pre.append(code)
    const label = document.createElement('span')
    label.className = 'f-code-bar'
    label.textContent = 'ts Copy'
    const list = document.createElement('ul')
    list.innerHTML = '<li></li>'
    root.replaceChildren(label, pre, list)
    return list.firstElementChild!
  }

  for (const holding of [false, true])
    it(`finds the edge and the bands where a walk from the start does${holding ? ', a box held' : ''}`, () => {
      const fake = fakeEnvironment()
      const root = document.createElement('div')
      document.body.append(root)
      const cursor = createRevealClock(fake.env).attach(root)
      const all = prose(900)
      let checked = 0
      const check = () => {
        for (const name of [REVEAL_VEIL, ...REVEAL_FRESH])
          for (const range of fake.ranges(name)) {
            const ends: Array<[Node, number]> = [[range.startContainer, range.startOffset]]
            if (name !== REVEAL_VEIL) ends.push([range.endContainer, range.endOffset])
            for (const [node, offset] of ends) {
              const [there, at] = placeOf(root, countOf(root, node, offset))
              expect(node).toBe(there)
              expect(offset).toBe(at)
              checked += 1
            }
          }
      }
      for (let turn = 0; turn < 60; turn += 1) {
        const box = draw(root, all.slice(0, 15 * (turn + 1)), turn)
        cursor.appended(15)
        if (holding) cursor.holdBox(box)
        check()
        fake.frame(16)
        check()
      }
      expect(fake.ranges(REVEAL_FRESH[2]).length).toBe(1)
      expect(checked).toBeGreaterThan(400)
      root.remove()
    })
})

describe('the text a root is counted for', () => {
  /** What the cursor walks: every text node that isn't in a code block's label. */
  function walked(root: HTMLElement): number {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let count = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (!node.parentElement?.closest('.f-code-bar')) count += (node as Text).length
    return count
  }

  it('is the text the cursor walks, whatever the root', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<p>Run <code>this</code> 😀:</p><!-- not text -->' +
      '<div class="yl-md__code"><pre><code><span class="k">const</span> ready = true\n</code></pre>' +
      '<span class="f-code-bar"><span class="f-code-lang">ts</span><button>Wrap</button>' +
      '<span class="f-code-bar">inner</span><button>Copy</button></span></div>' +
      '<ul><li>one</li><li></li></ul><span class="f-code-bar">lone</span>tail'
    document.body.append(root)

    expect(textLength(root)).toBe('Run this 😀:const ready = true\nonetail'.length)
    // The row, each of its blocks, a label, and what is inside a label.
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')])
      expect(textLength(el)).toBe(walked(el))
    root.remove()
  })
})
