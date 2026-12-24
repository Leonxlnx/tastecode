import { describe, expect, it } from 'vitest'
import { contrast, fromLch, hex, over, parseColour, readable, toLch } from './color.js'

const at = (text: string) => parseColour(text)!

describe('reading a colour', () => {
  it('takes hex, rgb, hsl and oklch', () => {
    expect(hex(at('#1a2b3c'))).toBe('#1a2b3c')
    expect(hex(at('#abc'))).toBe('#aabbcc')
    expect(hex(at('#11223380'))).toBe('#11223380')
    expect(hex(at('rgb(255 0 0)'))).toBe('#ff0000')
    expect(hex(at('rgba(0, 0, 0, 0.5)'))).toBe('#00000080')
    expect(hex(at('hsl(120 100% 25%)'))).toBe('#008000')
    expect(hex(at('oklch(1 0 0)'))).toBe('#ffffff')
    expect(hex(at('oklch(62.8% 0.2577 29.23)'))).toBe('#ff0000')
  })

  it('takes nothing else, least of all CSS', () => {
    for (const text of [
      '',
      'red',
      '#12',
      '#12345',
      'url(x)',
      'rgb(1 2)',
      'hsl(1e999, 50%, 50%)',
      'oklch(0.5 0.1 1e999)',
      'rgb(1e999 0 0)',
      '#fff; color: red',
      7,
      null,
    ])
      expect(parseColour(text)).toBeUndefined()
    expect(parseColour(`#${'f'.repeat(500)}`)).toBeUndefined()
  })
})

it('goes to OKLCH and back without moving a colour', () => {
  for (const one of ['#000000', '#ffffff', '#131313', '#e6b673', '#0b3d91', '#ff00ff', '#7a7a80'])
    expect(hex(fromLch(toLch(at(one))))).toBe(one)
})

it('brings a colour no screen shows back by its chroma only', () => {
  const wanted = { l: 0.7, c: 0.4, h: 150 }
  const got = toLch(fromLch(wanted))
  expect(got.l).toBeCloseTo(wanted.l, 1)
  expect(got.c).toBeLessThan(0.3)
  expect(Math.abs(got.h - wanted.h)).toBeLessThan(4)
})

it('measures contrast as WCAG does', () => {
  expect(contrast(at('#ffffff'), at('#000000'))).toBeCloseTo(21, 5)
  expect(contrast(at('#777777'), at('#ffffff'))).toBeCloseTo(4.48, 2)
  expect(hex(over(at('#ffffff80'), at('#000000')))).toBe('#808080')
})

describe('making a colour readable', () => {
  it('leaves one alone that reads already', () => {
    expect(readable(at('#ffffff'), [at('#111111')], 4.5)).toEqual(at('#ffffff'))
  })

  it('moves lightness only as far as needed and keeps the hue', () => {
    const before = at('#3b4ea8')
    const after = readable(before, [at('#14161f')], 4.5)
    expect(contrast(after, at('#14161f'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(after, at('#14161f'))).toBeLessThan(4.8)
    expect(Math.abs(toLch(after).h - toLch(before).h)).toBeLessThan(6)
  })

  it('turns round when its own way ends too early', () => {
    const ground = at('#9a9a9a')
    expect(contrast(readable(at('#a5a5a5'), [ground], 4.5), ground)).toBeGreaterThanOrEqual(4.5)
  })
})
