// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  blobOf,
  blurPx,
  dataUrlOf,
  FILE_MAX,
  fileProblem,
  keptSize,
  preparePicture,
} from './picture'

const file = (name: string, type: string, size = 10) => {
  const made = new File(['x'], name, { type })
  Object.defineProperty(made, 'size', { value: size })
  return made
}
const SCREEN = { width: 2560, height: 1600 }

describe('a picture that is handed over', () => {
  it('is refused in plain words when it is none, empty or far too large', () => {
    expect(fileProblem(file('a.jpg', 'image/jpeg'))).toBeUndefined()
    expect(fileProblem(file('a.jpg', 'image/jpeg', 40 * 1024 * 1024))).toBeUndefined()
    // What Windows gives an iPhone's picture for a type: none.
    expect(fileProblem(file('IMG_1.HEIC', ''))).toBeUndefined()
    expect(fileProblem(file('notes.txt', 'text/plain'))).toMatch(/Choose a picture/)
    expect(fileProblem(file('drawing.svg', 'image/svg+xml'))).toMatch(/Choose a picture/)
    expect(fileProblem(file('a.png', 'image/png', 0))).toBe('That file is empty.')
    expect(fileProblem(file('a.png', 'image/png', FILE_MAX + 1))).toMatch(/under 80 MB/)
  })

  it('says what to do with a HEIC the system cannot open, and asks nobody else', async () => {
    await expect(preparePicture(file('IMG_1.heic', ''))).rejects.toThrow(/Save it as a JPEG/)
    const pictureOf = vi.fn(async () => null)
    vi.stubGlobal('yolren', { pictureOf })
    await expect(preparePicture(file('IMG_1.heic', ''))).rejects.toThrow(/Save it as a JPEG/)
    expect(pictureOf).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})

describe('the copy that is kept', () => {
  it('is as sharp as the screen needs, and no larger than the picture', () => {
    // A camera's 60 megapixels.
    const kept = keptSize({ width: 9504, height: 6336 }, SCREEN)
    expect(kept.width).toBeGreaterThanOrEqual(2560)
    expect(kept.height).toBeGreaterThanOrEqual(1600)
    expect(kept.width * kept.height).toBeLessThanOrEqual(10_100_000)
    expect(keptSize({ width: 640, height: 480 }, SCREEN)).toEqual({ width: 640, height: 480 })
  })

  it('has a limit for a panorama and for a screen of any size', () => {
    const wide = keptSize({ width: 24000, height: 2000 }, { width: 7680, height: 4320 })
    expect(wide.width).toBeLessThanOrEqual(8000)
    expect(wide.width * wide.height).toBeLessThanOrEqual(10_100_000)
    expect(wide.width / wide.height).toBeCloseTo(12, 1)
  })

  it('goes to the host and back unchanged', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 250, 0])], { type: 'image/webp' })
    const back = blobOf(await dataUrlOf(blob))
    expect(back.type).toBe('image/webp')
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(new Uint8Array([1, 2, 250, 0]))
  })
})

it('blurs a little at first and much at the end of the slider', () => {
  expect(blurPx(0)).toBe(0)
  expect(blurPx(10)).toBeLessThan(2)
  expect(blurPx(100)).toBe(44)
  expect(blurPx(900)).toBe(44)
})
