// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  AIRY,
  arcAt,
  arcPath,
  bandPath,
  fitAsk,
  fitSaying,
  fitTitle,
  homeLayout,
  linesIn,
  MOST,
  QUIET_GAP,
  QUIET_LINE,
  QUIET_MOST,
  QUIET_SMALL,
  quietLayout,
  ringPath,
  roomFor,
  stairOf,
  trackingOf,
  widthAt,
  wordsHeight,
  type HomeBand,
  type HomeLayout,
  type HomeSpace,
} from './layout'
import { measureTitle } from './words'

const BOX = 153
const at = (width: number, height: number, count = 9, more: Partial<HomeSpace> = {}) =>
  homeLayout({ width, height, box: BOX, count, ...more })

/** The pages the windows have, less the sidebar and the tabs. */
const PAGES: [name: string, width: number, height: number][] = [
  ['1920', 1672, 1082],
  ['1920, sidebar closed', 1904, 1082],
  ['1280', 1032, 748],
  ['900', 652, 648],
  ['2560', 2312, 1248],
  ['1366', 1118, 716],
  ['with a side panel', 980, 1082],
  ['4K', 3592, 2108],
  ['wide and low', 2312, 700],
]

const everywhere = (check: (layout: HomeLayout, width: number, height: number) => void) => {
  for (const [, width, height] of PAGES)
    for (let count = 1; count <= 6; count++) check(at(width, height, count), width, height)
}

const sizes = (bands: HomeBand[]) => bands.map((band) => band.title)

describe('New chat’s layout', () => {
  it('keeps one distance: page to box, box to the first band, last band to the edges', () => {
    everywhere((layout, width, height) => {
      const { gap, bands, cx } = layout
      const top = height - gap - BOX
      expect(bands[0]!.top + bands[0]!.height).toBeCloseTo(top - gap, 0)
      expect(bands[0]!.inner).toBe(gap + 16)
      expect(bands.at(-1)!.top).toBeGreaterThanOrEqual(gap - 1)
      expect(layout.box + gap * 2).toBeLessThanOrEqual(width)
      // The last band ends `gap` from the page's edge, or runs out over it: never short of it. All of
      // them turn on the page.
      expect(cx + bands.at(-1)!.outer).toBeGreaterThanOrEqual(width - gap - 1)
      expect(cx).toBeLessThan(width)
    })
    for (const [width, height] of [
      [1672, 1082],
      [2312, 1248],
      [1118, 716],
    ] as const) {
      const { gap, cx, bands } = at(width, height)
      expect(Math.abs(cx + bands.at(-1)!.outer - (width - gap))).toBeLessThanOrEqual(1)
    }
    // Where the box already has its least width the last band comes a few pixels closer.
    const { gap, cx, bands, box } = at(1032, 748)
    expect(box).toBe(440)
    expect(cx + bands.at(-1)!.outer - (1032 - gap)).toBeLessThanOrEqual(4)
  })

  it('has bands that touch, one around the other, around one centre', () => {
    everywhere(({ bands, cy }) => {
      bands.forEach((band, i) => {
        expect(band.height).toBeCloseTo(band.outer - band.inner, 5)
        expect(band.top).toBeCloseTo(cy - band.outer, 5)
        if (i) expect(band.inner).toBe(bands[i - 1]!.outer)
      })
    })
  })

  it('is a quarter of a circle on every page: where there is no room the outer ones run out', () => {
    everywhere((layout) => {
      for (const band of layout.bands) {
        const path = bandPath(layout, band, 5000)
        expect(path).toContain(`A${band.outer} ${band.outer} `)
        expect(path).toContain(`A${band.inner} ${band.inner} `)
      }
    })
    // A small window: the band at the box is there whole, as thick beside it as over it.
    const { bands, cx } = at(652, 648)
    expect(cx + bands[0]!.outer).toBeLessThan(652)
    expect(cx + bands.at(-1)!.outer).toBeGreaterThan(652)
  })

  it('has edges cut on whole cells for a theme that is made of them', () => {
    const layout = at(1672, 1082, 9, { step: 6 })
    const { cx, cy, bands } = layout
    expect(cx % 6).toBe(0)
    expect((1082 - cy) % 6).toBe(0)
    const path = bandPath(layout, bands[1]!, 1382)
    expect(path).not.toContain('A')
    const numbers = [...path.matchAll(/[HV]([\d.]+)/g)].map(([, at_]) => Number(at_))
    const across = [...path.matchAll(/H([\d.]+)/g)].map(([, at_]) => Number(at_))
    expect(numbers.length).toBeGreaterThan(100)
    expect(across.filter((x) => x > 0).every((x) => (x - cx) % 6 === 0)).toBe(true)
    // The next band out begins on the very same steps.
    const steps = stairOf(bands[1]!.outer, 6)
    expect(steps).toEqual(stairOf(bands[2]!.inner, 6))
    steps.slice(1).forEach((x, i) => expect(x).toBeLessThanOrEqual(steps[i]!))
  })

  it('shares a band between a name, who asks, what is asked and the answers, where all have room', () => {
    const [first, second, third] = at(1672, 1082).bands
    expect(fitAsk(first!)).toMatchObject({ title: 48, ask: 26, over: 24, act: 44 })
    expect(fitAsk(second!)!.title).toBeGreaterThanOrEqual(32)
    expect(fitAsk(third!)).toBeNull()
    everywhere(({ bands }) => {
      for (const band of bands) {
        const fit = fitAsk(band)
        if (!fit) continue
        expect(fit.height).toBeLessThanOrEqual(band.height * 0.88)
        expect(fit.ask).toBeGreaterThan(band.meta)
        expect(fit.title).toBeGreaterThan(fit.ask * 1.6)
      }
    })
  })

  it('is level under all of its words on a page with no room beside the box', () => {
    const { bands, cx, gap } = at(430, 760)
    expect(bands.length).toBeGreaterThan(0)
    for (const band of bands) {
      expect(band.column).toBeLessThan(430)
      // It has begun to turn by the box's corner only.
      expect(gap + band.column - cx).toBeLessThanOrEqual(16)
    }
  })

  it('gives every band’s words the same share of it, and room', () => {
    everywhere(({ bands }) => {
      for (const band of bands)
        expect(wordsHeight(band.title, band.meta, 1, band.say)).toBeLessThanOrEqual(
          band.height * 0.75,
        )
    })
  })

  it('has three title sizes at most, up to 72, 48 and 36 on a full window', () => {
    everywhere(({ bands }) => expect(new Set(sizes(bands)).size).toBeLessThanOrEqual(3))
    expect(sizes(at(1672, 1082).bands)).toEqual([72, 48, 36, 36, 36])
  })

  it('has larger titles where there are only a few', () => {
    expect(at(1672, 1082, 2).bands[0]!.title).toBeGreaterThan(72)
  })

  it('shows five chats, four in a window of little height, and none of them cramped', () => {
    for (const [name, width, height] of PAGES)
      expect(at(width, height).bands, name).toHaveLength(height > 750 ? MOST : 4)
    expect(at(652, 420).bands.length).toBeLessThan(MOST)
    everywhere(({ bands }) => expect(bands.at(-1)!.title).toBeGreaterThanOrEqual(19))
  })

  it('has as many bands as there are chats', () => {
    for (const count of [1, 2, 3]) expect(at(1672, 1082, count).bands).toHaveLength(count)
    expect(at(1672, 1082, 0).bands).toHaveLength(0)
  })

  it('has a line for what was said only on the two large ones', () => {
    expect(at(1672, 1082).bands.map((band) => band.say)).toEqual([true, true, false, false, false])
  })

  it('gives the words at least the box’s width, and ends them before the light begins', () => {
    everywhere(({ bands, box, cx, gap }, width) => {
      for (const { column } of bands) {
        if (cx < width) expect(column).toBe(Math.max(box, cx - gap - 24))
        expect(gap + column).toBeLessThanOrEqual(Math.max(gap + box, cx))
      }
    })
  })

  it('leaves the box alone on a page too low for a band', () => {
    const low = at(900, 270)
    expect(low.bands).toHaveLength(0)
    expect(low.box).toBeGreaterThan(300)
    expect(low.gap).toBeGreaterThan(0)
  })

  it('never fails on a page of no size', () => {
    for (const [width, height] of [
      [0, 0],
      [100, 100],
      [320, 480],
    ] as const) {
      const layout = at(width, height)
      for (const band of layout.bands) {
        expect(Number.isFinite(band.outer)).toBe(true)
        expect(band.title).toBeGreaterThan(0)
      }
    }
  })

  it('puts edges on whole pixels of the screen', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
      const { cx, cy, bands } = at(1391, 877, 9, { scale })
      for (const edge of [cx, cy, ...bands.map((band) => band.outer)])
        expect(Math.abs(edge * scale - Math.round(edge * scale))).toBeLessThan(1e-6)
    }
  })

  it('goes on below the page', () => {
    const layout = at(1672, 1082)
    const path = bandPath(layout, layout.bands[0]!, 1382)
    expect(path.startsWith('M0 ')).toBe(true)
    expect(path).toContain('V1382H')
    expect(path.endsWith('H0Z')).toBe(true)
  })

  it('has its outline inside it, all the way around', () => {
    const layout = at(1672, 1082)
    const band = layout.bands[1]!
    const ring = ringPath(layout, band, 1382, 5)
    expect(ring).toContain(`A${band.outer - 5} ${band.outer - 5} `)
    expect(ring).toContain(`A${band.inner + 5} ${band.inner + 5} `)
    expect(ring.startsWith(`M5 ${band.top + 5}H`)).toBe(true)
    expect(ring.endsWith(`H5V${band.top + 5}`)).toBe(true)
  })
})

describe('a chat box that grows', () => {
  it('uses the space over it first, then the bands make room in steps, not line by line', () => {
    expect(roomFor(0, 0, 56)).toBe(0)
    // Three lines of text: nothing moves.
    expect(roomFor(20, 0, 56)).toBe(0)
    expect(roomFor(40, 0, 56)).toBe(0)
    const more = Array.from({ length: 30 }, (_, i) => roomFor(41 + i, 0, 56))
    expect(new Set(more).size).toBe(1)
    expect(more[0]).toBeGreaterThanOrEqual(30)
  })

  it('takes just what a note over it needs', () => {
    expect(roomFor(0, 30, 56)).toBe(0)
    expect(roomFor(0, 52, 56)).toBe(12)
  })
})

describe('Quiet’s list and its arcs', () => {
  const quiet = (width: number, height: number, count = 9) =>
    quietLayout({ width, height, box: BOX, count })

  it('has an arc for each row, as thin as the row, one around the other and the box', () => {
    for (const [name, width, height] of PAGES) {
      const { bands, cx, cy, gap } = quiet(width, height)
      expect(bands[0]!.top + bands[0]!.height, name).toBeCloseTo(height - gap * 2 - BOX, 0)
      expect(cx, name).toBeLessThan(width)
      bands.forEach((band, i) => {
        expect(band.top, name).toBeCloseTo(cy - band.outer, 5)
        expect(band.outer - band.inner, name).toBe(band.height)
        if (i) expect(band.inner, name).toBe(bands[i - 1]!.outer)
      })
    }
  })

  it('has its last arc as far from the page’s edge as the bands have theirs, where there is room', () => {
    const { bands, cx, gap } = quiet(1672, 1082)
    expect(Math.abs(cx + bands.at(-1)!.outer - (1672 - gap))).toBeLessThanOrEqual(1)
  })

  it('begins each arc as a line where the row ends, that opens as it turns', () => {
    const { bands, cx, cy, gap, box } = quiet(1672, 1082)
    const band = bands[2]!
    const line = band.inner + 18
    const begin = arcAt(band, line, 0)
    expect(begin).toEqual({ inner: line - 1, outer: line + 1, grown: 0 })
    let thick = 0
    for (let angle = 0; angle <= Math.PI / 2; angle += 0.05) {
      const { inner, outer } = arcAt(band, line, angle)
      expect(inner).toBeGreaterThanOrEqual(band.inner)
      expect(outer).toBeLessThanOrEqual(band.outer)
      expect(outer - inner).toBeGreaterThanOrEqual(thick)
      thick = outer - inner
    }
    expect(thick).toBeCloseTo(band.height, 5)
    const path = arcPath({ cx, cy }, band, line, gap + box, 1300)
    expect(path.startsWith(`M${gap + box} ${cy - line - 1}L${cx.toFixed(1)} `)).toBe(true)
    expect(path).toContain('V1300H')
  })

  it('has the box where the bands have it', () => {
    for (const [, width, height] of PAGES) {
      const { box, gap } = at(width, height)
      expect(quiet(width, height)).toMatchObject({ box, gap })
    }
  })

  it('shows seven chats at most, what has room, and no more than there are', () => {
    expect(quiet(1672, 1082).bands).toHaveLength(QUIET_MOST)
    expect(quiet(1672, 1082, 3).bands).toHaveLength(3)
    const low = quiet(900, 420).bands
    expect(low.length).toBeGreaterThan(0)
    expect(low.length).toBeLessThan(QUIET_MOST)
    expect(quiet(900, 240).bands).toHaveLength(0)
  })

  it('is larger in a large window', () => {
    expect(quiet(2312, 1248).name).toBeGreaterThan(quiet(1672, 1082).name)
    expect(quiet(1672, 1082).first).toBe(32)
    // In a narrow box the first title leaves room for the project and the time beside it.
    const { box, first, name } = quiet(1032, 748)
    expect(first).toBeLessThanOrEqual(box / 17)
    expect(first).toBeGreaterThan(name * 1.5)
  })
})

describe('Quiet’s first name on two lines', () => {
  it('has room on its row, with its small line, and is never larger than on one', () => {
    for (const [name, width, height] of PAGES) {
      const quiet = quietLayout({ width, height, box: BOX, count: 7 })
      expect(quiet.two, name).toBeLessThanOrEqual(quiet.first)
      expect(quiet.two, name).toBeGreaterThan(quiet.name)
      const words = 2 * quiet.two * QUIET_LINE + QUIET_GAP + QUIET_SMALL * quiet.name
      if (quiet.bands[0]) expect(words, name).toBeLessThan(quiet.bands[0].height - 4)
    }
  })
})

describe('a title on its band', () => {
  const layout = at(1672, 1082)
  const [first, , third] = layout.bands
  const fit = (band: HomeBand | undefined, title: string) =>
    fitTitle(band!, measureTitle(title, 'sans-serif'))
  /** Letters are half as wide as they are high here, less their tracking: a title of this share of
      a line at the band's size. */
  const letters = (band: HomeBand | undefined, share: number) => {
    const { column, title } = band!
    return 'x'.repeat(Math.floor((column * share) / title / (0.5 + trackingOf(title))))
  }

  it('has large letters close together, and small ones with their air', () => {
    expect(trackingOf(72)).toBeCloseTo(-0.046, 5)
    expect(trackingOf(20)).toBeGreaterThan(-0.021)
    for (let size = 17; size < 90; size++)
      expect(trackingOf(size + 1)).toBeLessThanOrEqual(trackingOf(size))
    expect(widthAt({ width: 5, letters: 10 }, 72)).toBeCloseTo(72 * 4.54, 5)
  })

  it('has the band’s size when it fits', () => {
    expect(fit(first, 'Hero copy variations')).toEqual({
      size: 72,
      lines: 1,
      say: true,
      cut: false,
    })
  })

  it('takes two lines on a high band, at the one size they have there', () => {
    const long = fit(first, 'Soften the prompt bar focus ring and look at it')
    expect(long).toMatchObject({ lines: 2, cut: false })
    expect(long.size).toBeGreaterThanOrEqual(72 * 0.7)
    // However long the name is, the page has no size more.
    for (const share of [1.05, 1.2, 1.5, 1.8])
      expect(fit(first, letters(first, share)).size).toBe(long.size)
  })

  it('leaves no empty line under a name that fits on one at the size of two', () => {
    // As many letters as a line just does not hold at the band's size.
    const near = fit(first, letters(first, 1.04))
    expect(near).toMatchObject({ lines: 1, say: true, cut: false })
    expect(near.size).toBe(fit(first, letters(first, 1.5)).size)
  })

  it('is smaller before it takes the room of what a chat asks', () => {
    const [low] = at(1032, 748).bands
    const near = Math.round(low!.title * 0.7)
    const saying = (band: HomeBand | undefined, share: number, size = near) =>
      fitSaying(band!, measureTitle(letters(band, share), 'sans-serif'), size)
    // The band has no line for it of its own, but room for one under one line.
    expect(low!.say).toBe(false)
    expect(saying(low, 0.9)).toEqual({ size: low!.title, lines: 1, say: true, cut: false })
    expect(saying(low, 1.35)).toEqual({ size: near, lines: 1, say: true, cut: false })
    // Too long for that too: the name has its two lines, and what it asks goes with the facts.
    expect(saying(low, 1.6)).toMatchObject({ lines: 2, say: false })
    // Where both have room it is as any other.
    expect(saying(first, 1.5, 55)).toEqual(fit(first, letters(first, 1.5)))
  })

  it('says what is new on the facts’ line where a line of its own would crowd the band', () => {
    const name = measureTitle('Hero copy variations', 'sans-serif')
    // A chat that waits takes the room there is; one with news only what is to spare.
    const waits = fitSaying(third!, name, third!.title)
    const news = fitSaying(third!, name, third!.title, AIRY)
    expect(waits).toMatchObject({ lines: 1, say: true })
    expect(news).toEqual({ ...waits, say: false })
    // A high band has some to spare.
    expect(fitSaying(first!, name, first!.title, AIRY).say).toBe(true)
  })

  it('stays on its one line on a low band, at its size, and is cut there', () => {
    expect(fit(third, letters(third, 0.9))).toMatchObject({ size: 36, lines: 1, cut: false })
    expect(fit(third, letters(third, 1.2))).toMatchObject({ size: 36, lines: 1, cut: true })
  })

  it('breaks a name after its hyphens, so a long one stays large', () => {
    const slug = measureTitle('analysiere-mal-wieso-hier-die-tests', 'sans-serif')
    expect(Math.max(...slug.words.map((word) => word.width))).toBeLessThan(slug.width / 3)
    expect(fitTitle(first!, slug)).toMatchObject({ lines: 2, cut: false })
  })

  it('is cut when it is longer than its lines, and says so', () => {
    expect(fit(first, 'word '.repeat(60).trim())).toMatchObject({ lines: 2, cut: true })
    expect(fit(first, 'x'.repeat(300))).toMatchObject({ cut: true })
  })

  it('never takes more lines than it says, nor more height than its band has', () => {
    for (let count = 1; count < 40; count++)
      for (const band of layout.bands) {
        const title = measureTitle('sidebar '.repeat(count).trim(), 'sans-serif')
        const { size, lines, cut, say } = fitTitle(band, title)
        expect(size).toBeGreaterThanOrEqual(band.title * 0.7)
        expect(wordsHeight(size, band.meta, lines, say)).toBeLessThanOrEqual(band.height)
        if (!cut) expect(linesIn(title, size, band.column * 1.02)).toBeLessThanOrEqual(lines)
      }
  })
})
