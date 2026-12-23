import type { ThemeWallpaper } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { groundOf } from './ground'

const program: ThemeWallpaper = {
  kind: 'program',
  program: 'rain.glsl',
  still: '#101418',
  shade: 40,
  sliders: [],
}
const at = (over: Partial<Parameters<typeof groundOf>[0]> = {}) => {
  const { behind, open } = groundOf({
    look: 'bands',
    source: 'bands',
    wallpaper: undefined,
    own: false,
    ...over,
  })
  return [behind, open]
}

describe('who leads on New chat', () => {
  it('is the bands, where a theme has no wallpaper', () => {
    expect(at()).toEqual(['bands', false])
    expect(at({ look: 'quiet' })).toEqual(['bands', false])
  })

  it('is a theme’s wallpaper, unless the theme leaves the page to the bands', () => {
    expect(at({ wallpaper: program })).toEqual(['theme', true])
    expect(at({ wallpaper: { ...program, leads: false } })).toEqual(['bands', false])
    // The list has room for it either way.
    expect(at({ look: 'quiet', wallpaper: { ...program, leads: false } })).toEqual(['theme', true])
  })

  it('is the bands on a wallpaper of one colour, which is their paper', () => {
    const wallpaper: ThemeWallpaper = { kind: 'colour', still: '#101418' }
    expect(at({ wallpaper })).toEqual(['theme', false])
  })

  it('is what the person takes, over any theme', () => {
    expect(at({ own: true, source: 'gradient' })).toEqual(['gradient', true])
    expect(at({ own: true, source: 'picture', wallpaper: program })).toEqual(['picture', true])
    // No wallpaper at all: the bands are in full.
    expect(at({ own: true, source: 'off', wallpaper: program })).toEqual(['bands', false])
    expect(at({ own: true, source: 'off', look: 'quiet' })).toEqual(['off', false])
  })

  it('leaves the new page to everybody who had a background before it', () => {
    expect(at({ source: 'gradient' })).toEqual(['bands', false])
    expect(at({ source: 'gradient', look: 'quiet' })).toEqual(['gradient', true])
  })
})
