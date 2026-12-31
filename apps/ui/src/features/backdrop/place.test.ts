import { describe, expect, it } from 'vitest'
import { drawnOn, held, partOf, placed, stageOf } from './place'

const SCREEN = { width: 1707, height: 1067 }
const PHOTO = { width: 2560, height: 1600 }
const PANORAMA = { width: 7000, height: 1167 }

describe('where the background picture lies', () => {
  it('is as large as the screen, never as the window', () => {
    expect(stageOf({ width: 900, height: 600 }, SCREEN)).toEqual(SCREEN)
    // A window over two screens is larger than either.
    expect(stageOf({ width: 3000, height: 600 }, SCREEN)).toEqual({ width: 3000, height: 1067 })
    // Asked before there is a screen to know of.
    expect(stageOf({ width: 900, height: 600 }, { width: 0, height: 0 })).toEqual({
      width: 900,
      height: 600,
    })
  })

  it('covers it whatever its shape, without being cut or stretched', () => {
    for (const picture of [
      PHOTO,
      PANORAMA,
      { width: 600, height: 4000 },
      { width: 70, height: 70 },
    ]) {
      const drawn = drawnOn(SCREEN, picture)
      expect(drawn.width).toBeGreaterThanOrEqual(SCREEN.width)
      expect(drawn.height).toBeGreaterThanOrEqual(SCREEN.height)
      expect(drawn.width / drawn.height / (picture.width / picture.height)).toBeCloseTo(1, 1)
    }
  })

  it('has the chosen part in the middle, as far as the picture reaches', () => {
    const window = { width: 1200, height: 800 }
    const drawn = drawnOn(SCREEN, PANORAMA)
    const middle = placed(drawn, window, { x: 0.5, y: 0.5 })
    expect(Math.abs(middle.x + window.width / 2 - drawn.width / 2)).toBeLessThanOrEqual(1)
    expect(placed(drawn, window, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
    expect(placed(drawn, window, { x: 1, y: 1 })).toEqual({
      x: drawn.width - window.width,
      y: drawn.height - window.height,
    })
    const part = partOf(drawn, window, middle)
    expect(part.left + part.width / 2).toBeCloseTo(0.5, 2)
  })

  it('stays where it is while a window is pulled smaller or larger', () => {
    const drawn = drawnOn(SCREEN, PANORAMA)
    const at = placed(drawn, { width: 1200, height: 800 }, { x: 0.4, y: 0.5 })
    for (let width = 1200; width >= 400; width -= 7)
      expect(held(drawn, { width, height: 800 }, at)).toEqual(at)
    for (let width = 1200; width <= 1707; width += 7)
      expect(held(drawn, { width, height: 800 }, at)).toEqual(at)
  })

  it('moves only where it would end inside the window, and then just as far', () => {
    const drawn = drawnOn(SCREEN, PHOTO)
    const at = placed(drawn, { width: 900, height: 700 }, { x: 0.9, y: 0.5 })
    expect(at.x).toBe(drawn.width - 900)
    const larger = held(drawn, { width: 1000, height: 700 }, at)
    expect(larger).toEqual({ x: drawn.width - 1000, y: at.y })
    // Never a gap at the end.
    for (let width = 900; width <= SCREEN.width; width += 11) {
      const to = held(drawn, { width, height: 1067 }, at)
      expect(to.x + width).toBeLessThanOrEqual(drawn.width)
      expect(to.x).toBeGreaterThanOrEqual(0)
    }
  })
})
