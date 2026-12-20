import { describe, expect, it } from 'vitest'
import { parseKeys, pictureSize, toScreen } from './geometry.js'

describe('computer-use pictures', () => {
  it('keeps a small screen as it is and scales a large one down to fit 1280 x 800', () => {
    expect(pictureSize({ width: 1024, height: 768 })).toEqual({ width: 1024, height: 768 })
    expect(pictureSize({ width: 1920, height: 1080 })).toEqual({ width: 1280, height: 720 })
    expect(pictureSize({ width: 2560, height: 1600 })).toEqual({ width: 1280, height: 800 })
    expect(pictureSize({ width: 3840, height: 2160 })).toEqual({ width: 1280, height: 720 })
    // A tall screen is bound by its height.
    expect(pictureSize({ width: 1080, height: 1920 })).toEqual({ width: 450, height: 800 })
  })

  it('maps a picture pixel to the screen pixel under its centre', () => {
    const fullHd = { width: 1920, height: 1080 }
    expect(toScreen({ x: 0, y: 0 }, fullHd)).toEqual({ x: 0, y: 0 })
    expect(toScreen({ x: 640, y: 360 }, fullHd)).toEqual({ x: 960, y: 540 })
    expect(toScreen({ x: 1279, y: 719 }, fullHd)).toEqual({ x: 1919, y: 1079 })
    // Unscaled, a pixel is itself.
    expect(toScreen({ x: 10, y: 20 }, { width: 1024, height: 768 })).toEqual({ x: 10, y: 20 })
  })

  it('refuses a point outside the picture instead of clicking its edge', () => {
    const fullHd = { width: 1920, height: 1080 }
    expect(toScreen({ x: 1280, y: 10 }, fullHd)).toBeUndefined()
    expect(toScreen({ x: 10, y: 720 }, fullHd)).toBeUndefined()
    expect(toScreen({ x: -1, y: 10 }, fullHd)).toBeUndefined()
  })
})

describe('computer-use keys', () => {
  it('reads keys and combinations, with the usual other names', () => {
    expect(parseKeys('enter')).toEqual({ modifiers: [], key: 'enter' })
    expect(parseKeys('Return')).toEqual({ modifiers: [], key: 'enter' })
    expect(parseKeys('ctrl+c')).toEqual({ modifiers: ['ctrl'], key: 'c' })
    expect(parseKeys('Ctrl + Shift + T')).toEqual({ modifiers: ['ctrl', 'shift'], key: 't' })
    expect(parseKeys('cmd+space')).toEqual({ modifiers: ['meta'], key: 'space' })
    expect(parseKeys('alt+F4')).toEqual({ modifiers: ['alt'], key: 'f4' })
    expect(parseKeys('win')).toEqual({ modifiers: [], key: 'meta' })
    expect(parseKeys('ctrl+/')).toEqual({ modifiers: ['ctrl'], key: '/' })
    expect(parseKeys('ctrl+plus')).toEqual({ modifiers: ['ctrl'], key: '+' })
    expect(parseKeys('ctrl+ctrl+a')).toEqual({ modifiers: ['ctrl'], key: 'a' })
  })

  it('names what is wrong with a key it does not know', () => {
    expect(() => parseKeys('hyper+x')).toThrow(/"hyper" is not a key name/)
    expect(() => parseKeys('ctrl+')).toThrow(/is not a key/)
    expect(() => parseKeys('a+b')).toThrow(/"a" cannot be held/)
    expect(() => parseKeys('f25')).toThrow(/not a key name/)
    expect(() => parseKeys('é')).toThrow(/not a key name/)
  })
})
