// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  bandPath,
  fitTitle,
  homeLayout,
  linesIn,
  MOST,
  quietLayout,
  roomFor,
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
      // Every band comes down to the floor, the last one `gap` from the page's edge.
      expect(cx + bands.at(-1)!.outerX).toBeCloseTo(width - gap, 0)
    })
  })

  it('has bands that touch, one around the other, around one centre', () => {
    everywhere(({ bands, cy }) => {
      bands.forEach((band, i) => {
        expect(band.height).toBeGreaterThan(0)
        expect(band.top).toBeCloseTo(cy - band.outer, 5)
        expect(band.outerX - band.innerX).toBeGreaterThanOrEqual(23)
        if (!i) return
        expect(band.inner).toBe(bands[i - 1]!.outer)
        expect(band.innerX).toBe(bands[i - 1]!.outerX)
      })
    })
  })

  it('turns in quarters of a circle where the page has the shape for it', () => {
    const { bands } = at(1672, 1082)
    for (const { outer, outerX } of bands) expect(Math.abs(outerX / outer - 1)).toBeLessThan(0.03)
  })

  it('runs straight off a page with no room beside the box, words and all', () => {
    const { bands, cx } = at(430, 760)
    expect(bands.length).toBeGreaterThan(0)
    expect(cx).toBeGreaterThanOrEqual(430)
    for (const band of bands) expect(band.column).toBeLessThan(430)
  })

  it('gives every band’s words the same share of it, and room', () => {
    everywhere(({ bands }) => {
      for (const band of bands)
        expect(wordsHeight(band.title, band.meta, 1, band.say)).toBeLessThanOrEqual(
          band.height * 0.75,
        )
    })
  })

  it('has three title sizes at most, 72, 48 and 36 on a full window', () => {
    everywhere(({ bands }) => expect(new Set(sizes(bands)).size).toBeLessThanOrEqual(3))
    expect(sizes(at(1672, 1082).bands)).toEqual([72, 48, 36, 36, 36])
  })

  it('has larger titles where there are only a few', () => {
    expect(at(1672, 1082, 2).bands[0]!.title).toBeGreaterThan(72)
  })

  it('shows five chats in every usual window, never more in a smaller one', () => {
    for (const [name, width, height] of PAGES)
      if (name !== 'wide and low') expect(at(width, height).bands, name).toHaveLength(MOST)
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

  it('lets a title run on under the start of a higher band’s wider curve', () => {
    const { bands, box } = at(1672, 1082)
    expect(bands[0]!.column).toBeGreaterThan(box)
    expect(bands.at(-1)!.column).toBeGreaterThan(bands[0]!.column)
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
        expect(Number.isFinite(band.outer) && Number.isFinite(band.outerX)).toBe(true)
        expect(band.title).toBeGreaterThan(0)
      }
    }
  })

  it('puts edges on whole pixels of the screen', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
      const { cx, cy, bands } = at(1391, 877, 9, { scale })
      for (const edge of [cx, cy, ...bands.flatMap((band) => [band.outer, band.outerX])])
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

  it('keeps every band whole: the last ones go before one is cut', () => {
    const rest = at(1032, 748)
    for (const grown of [66, 132, 264]) {
      const layout = at(1032, 748, 9, { grown })
      expect(layout.cx).toBe(rest.cx)
      expect(layout.bands.at(-1)!.top).toBeGreaterThanOrEqual(layout.gap - 1)
      expect(layout.bands[0]!.top + layout.bands[0]!.height).toBeCloseTo(
        748 - layout.gap * 2 - BOX - grown,
        0,
      )
      for (const band of layout.bands)
        expect(wordsHeight(band.title, band.meta)).toBeLessThanOrEqual(band.height)
    }
    expect(at(1032, 748, 9, { grown: 264 }).bands.length).toBeLessThan(rest.bands.length)
  })
})

describe('Quiet’s two arcs', () => {
  const quiet = (width: number, height: number, count = 5) =>
    quietLayout({ width, height, box: BOX, count })

  it('go around the box and its list, and land where the bands do', () => {
    for (const [name, width, height] of PAGES) {
      const { bands, cx, cy, gap, rows } = quiet(width, height)
      expect(rows, name).toBe(5)
      expect(bands, name).toHaveLength(2)
      expect(bands[1]!.top, name).toBeGreaterThanOrEqual(gap - 1)
      expect(Math.abs(cx + bands[1]!.outerX - (width - gap)), name).toBeLessThanOrEqual(1)
      expect(cy - bands[1]!.outer, name).toBeCloseTo(bands[1]!.top, 5)
    }
  })

  it('have the box where the bands have it', () => {
    for (const [, width, height] of PAGES) {
      const { box, gap } = at(width, height)
      expect(quiet(width, height)).toMatchObject({ box, gap })
    }
  })

  it('go before the list does, and the list shows what has room', () => {
    expect(quiet(430, 700)).toMatchObject({ bands: [], rows: 5 })
    expect(quiet(900, 420).rows).toBeLessThan(5)
    expect(quiet(900, 240).rows).toBe(0)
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

  it('goes one step down when that holds it on one line', () => {
    expect(fit(first, letters(first, 1.12))).toMatchObject({ size: 62, lines: 1, cut: false })
    expect(fit(third, letters(third, 1.12))).toMatchObject({ size: 31, lines: 1, cut: false })
  })

  it('takes two lines then, near its size, and keeps its line of its own where it can', () => {
    const long = fit(first, 'Soften the prompt bar focus ring and look at it')
    expect(long).toMatchObject({ lines: 2, say: true, cut: false })
    expect(long.size).toBeGreaterThanOrEqual(72 * 0.72)
    expect(
      fit(third, 'Move the settings search into the header and keep its keyboard order'),
    ).toMatchObject({
      lines: 2,
      cut: false,
    })
  })

  it('breaks a name after its hyphens, so a long one stays large', () => {
    const slug = measureTitle('analysiere-mal-wieso-hier-die-tests', 'sans-serif')
    expect(Math.max(...slug.words.map((word) => word.width))).toBeLessThan(slug.width / 3)
    expect(fitTitle(first!, slug)).toMatchObject({ lines: 2, cut: false })
  })

  it('is cut when it is longer than two smaller lines, and says so', () => {
    expect(fit(third, 'word '.repeat(60).trim())).toMatchObject({ cut: true })
    expect(fit(third, 'x'.repeat(300))).toMatchObject({ cut: true })
  })

  it('never takes more lines than it says, nor more height than its band has', () => {
    for (let count = 1; count < 40; count++)
      for (const band of layout.bands) {
        const title = measureTitle('sidebar '.repeat(count).trim(), 'sans-serif')
        const { size, lines, cut, say } = fitTitle(band, title)
        expect(size).toBeGreaterThanOrEqual(band.title * 0.6)
        expect(wordsHeight(size, band.meta, lines, say)).toBeLessThanOrEqual(band.height)
        if (!cut) expect(linesIn(title, size, band.column * 1.02)).toBeLessThanOrEqual(lines)
      }
  })
})
