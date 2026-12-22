// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  bandPath,
  fitTitle,
  homeLayout,
  MOST,
  wordsHeight,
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
]

const everywhere = (check: (layout: HomeLayout, width: number, height: number) => void) => {
  for (const [, width, height] of PAGES)
    for (let count = 1; count <= 6; count++) check(at(width, height, count), width, height)
}

describe('New chat’s layout', () => {
  it('keeps one distance: page to box, box to the first band, last band to the top', () => {
    everywhere((layout, width, height) => {
      const { gap, bands } = layout
      const top = height - gap - BOX
      expect(bands[0]!.top + bands[0]!.height).toBeCloseTo(top - gap, 0)
      expect(bands[0]!.inner).toBe(gap + 16)
      expect(bands.at(-1)!.top).toBeGreaterThanOrEqual(gap - 1)
      expect(layout.box + gap * 2).toBeLessThanOrEqual(width)
    })
  })

  it('has bands that touch, one around the other, around one centre', () => {
    everywhere(({ bands, cy }) => {
      bands.forEach((band, i) => {
        expect(band.height).toBeGreaterThan(0)
        expect(band.top).toBeCloseTo(cy - band.outer, 5)
        if (i) expect(band.inner).toBe(bands[i - 1]!.outer)
      })
    })
  })

  it('gives every band’s words the same share of it, and room', () => {
    everywhere(({ bands }) => {
      for (const band of bands)
        expect(wordsHeight(band.title, band.meta)).toBeLessThanOrEqual(band.height * 0.75)
    })
    const small = at(1032, 748).bands.map((one) => wordsHeight(one.title, one.meta) / one.height)
    const large = at(1672, 1082).bands.map((one) => wordsHeight(one.title, one.meta) / one.height)
    for (const share of [...small, ...large]) expect(share).toBeCloseTo(large[0]!, 1)
  })

  it('has three title sizes at most, 72, 48 and 36 on a full window', () => {
    everywhere(({ bands }) =>
      expect(new Set(bands.map((band) => band.title)).size).toBeLessThanOrEqual(3),
    )
    expect(at(1672, 1082).bands.map((band) => band.title)).toEqual([72, 48, 36, 36, 36])
  })

  it('shows five chats on a full window, and fewer before their titles get too small', () => {
    expect(at(1672, 1082).bands).toHaveLength(MOST)
    expect(at(1032, 748).bands).toHaveLength(4)
    everywhere(({ bands }) => expect(bands.at(-1)!.title).toBeGreaterThanOrEqual(19))
  })

  it('has as many bands as there are chats', () => {
    for (const count of [1, 2, 3]) expect(at(1672, 1082, count).bands).toHaveLength(count)
    expect(at(1672, 1082, 0).bands).toHaveLength(0)
  })

  it('stands two whole bends in every page', () => {
    for (const [, width, height] of PAGES) {
      const { cx, bands } = at(width, height)
      if (width >= 640) expect(cx + bands[1]!.outer, `${width}`).toBeLessThanOrEqual(width)
    }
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

  it('goes on below the page, so the drawing can rise', () => {
    const layout = at(1672, 1082)
    const path = bandPath(layout, layout.bands[0]!, 1382)
    expect(path.startsWith('M0 ')).toBe(true)
    expect(path).toContain('V1382H')
    expect(path.endsWith('H0Z')).toBe(true)
  })
})

describe('a title on its band', () => {
  const layout = at(1672, 1082)
  const [first, , third] = layout.bands
  /** Letters about half as wide as they are high. */
  const fit = (band: typeof first, title: string) =>
    fitTitle(
      layout,
      band!,
      title.length * 0.5,
      Math.max(...title.split(' ').map((one) => one.length)) * 0.5,
    )

  it('has the band’s size when it fits', () => {
    expect(fit(first, 'Hero copy variations')).toEqual({ size: 72, lines: 1 })
  })

  it('keeps the first one the largest when it nearly fits', () => {
    expect(fit(first, 'Audit the sidebar spacing')).toEqual({ size: 59, lines: 1 })
    expect(fit(third, 'x'.repeat(42))).toEqual({ size: 36, lines: 1 })
  })

  it('takes the next size when that holds it, on one line or on two', () => {
    expect(fit(first, 'Soften the prompt bar focus')).toEqual({ size: 48, lines: 1 })
    expect(fit(first, 'Soften the prompt bar focus ring')).toEqual({ size: 48, lines: 2 })
  })

  it('breaks a name after its hyphens, so a long one stays large', () => {
    const slug = measureTitle('analysiere-mal-wieso-hier-die-tests', 'sans-serif')
    expect(slug.word).toBeLessThan(slug.width / 3)
    expect(fitTitle(layout, first!, slug.width, slug.word)).toEqual({ size: 48, lines: 2 })
  })

  it('takes the smallest size when it is longer still', () => {
    const long = fit(first, 'Why does the transcript lose its place when an answer streams')
    expect(long).toEqual({ size: 36, lines: 2 })
  })

  it('keeps one line where the band has no room for two', () => {
    expect(fit(third, 'x'.repeat(80))).toEqual({ size: 36, lines: 1 })
  })

  it('only uses the three sizes, the first near its own', () => {
    for (let length = 1; length < 120; length++)
      for (const band of layout.bands) {
        const { size } = fit(band, 'word '.repeat(length / 5 + 1).trim())
        if (band === first && size > 48) expect(size).toBeGreaterThanOrEqual(72 * 0.8)
        else expect([72, 48, 36]).toContain(size)
      }
  })
})
