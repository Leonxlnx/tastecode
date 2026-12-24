// @vitest-environment happy-dom
import type { ThemeWallpaper } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { behindChats, groundOf } from './ground'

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

  it('is the bands alone on a page with no room for a theme’s picture beside the words', () => {
    expect(at({ wallpaper: program, roomy: false })).toEqual(['bands', false])
    expect(at({ look: 'quiet', wallpaper: program, roomy: false })).toEqual(['bands', false])
    // The person's own goes over the whole page, however wide that is.
    expect(at({ own: true, source: 'picture', roomy: false })).toEqual(['picture', true])
  })

  it('leaves the new page to everybody who had a background before it', () => {
    expect(at({ source: 'gradient' })).toEqual(['bands', false])
    expect(at({ source: 'gradient', look: 'quiet' })).toEqual(['gradient', true])
  })

  it('is the theme’s again under every theme once there is no other background', () => {
    // Taken under this theme; the theme's own was asked back under another one.
    expect(at({ own: true, source: 'bands', wallpaper: program })).toEqual(['theme', true])
    expect(at({ own: true, source: 'bands', look: 'quiet', wallpaper: program })).toEqual([
      'theme',
      true,
    ])
  })

  it('stays with the bands while the picture somebody chose is not there', () => {
    expect(at({ own: true, source: 'picture', pictured: false })).toEqual(['picture', false])
  })
})

describe('what stands quietly behind a chat', () => {
  const behind = (over: Partial<Parameters<typeof behindChats>[0]> = {}) =>
    behindChats({
      theme: 'mine',
      look: 'bands',
      source: 'bands',
      wallpaper: undefined,
      own: false,
      ...over,
    })

  it('is the theme’s wallpaper, also one that leaves New chat to the bands', () => {
    expect(behind({ wallpaper: program })).toBe('theme')
    expect(behind({ wallpaper: { ...program, leads: false } })).toBe('theme')
    expect(behind({ wallpaper: { kind: 'colour', still: '#101418' } })).toBeNull()
  })

  it('is what the person took', () => {
    expect(behind({ own: true, source: 'pattern', wallpaper: program })).toBe('pattern')
    expect(behind({ own: true, source: 'picture' })).toBe('picture')
    expect(behind({ own: true, source: 'picture', pictured: false })).toBeNull()
    expect(behind({ own: true, source: 'off' })).toBeNull()
  })

  it('is the app’s own colours in the app’s own theme, and nothing foreign in another', () => {
    expect(behind({ theme: 'syntax' })).toBe('gradient')
    expect(behind()).toBeNull()
    expect(behind({ source: 'gradient' })).toBeNull()
  })

  it('is nothing new for whoever had a picture or a pattern before the bands', () => {
    for (const source of ['picture', 'pattern'] as const)
      expect(behind({ theme: 'syntax', source })).toBeNull()
    expect(behind({ theme: 'syntax', source: 'gradient' })).toBe('gradient')
  })

  it('is the theme’s wallpaper again once there is no other background', () => {
    expect(behind({ own: true, source: 'bands', wallpaper: program })).toBe('theme')
  })
})
