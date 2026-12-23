import { describe, expect, it } from 'vitest'
import { clipboardPng, MAX_CLIPBOARD_IMAGE_BYTES } from './clipboard-image.js'

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const png = (size: number) => {
  const bytes = new Uint8Array(size)
  bytes.set(SIGNATURE)
  return bytes
}

describe('clipboardPng', () => {
  it('accepts a PNG from the renderer as it is', () => {
    const picture = png(64)
    expect(clipboardPng(picture)).toBe(picture)
  })

  it('rejects anything that is not PNG bytes', () => {
    expect(() => clipboardPng('iVBORw0KGgo=')).toThrow('Invalid clipboard image')
    expect(() => clipboardPng([...png(64)])).toThrow('Invalid clipboard image')
    expect(() => clipboardPng(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]))).toThrow(
      'Invalid clipboard image',
    )
    expect(() => clipboardPng(new Uint8Array(SIGNATURE))).toThrow('Invalid clipboard image')
  })

  it('rejects a payload larger than any Simulator screenshot', () => {
    expect(() => clipboardPng(png(MAX_CLIPBOARD_IMAGE_BYTES + 1))).toThrow(
      'Invalid clipboard image',
    )
  })
})
