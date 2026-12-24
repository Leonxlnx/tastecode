import { builtInTheme, readTheme } from '@harness/themes'
import { describe, expect, it } from 'vitest'
import {
  fileOf,
  valueOf,
  wallpaperIn,
  withBothLooks,
  withCorners,
  withFont,
  withGrain,
  withColour,
  withSeed,
  withWallpaper,
  withWallpaperValue,
  type ThemeFile,
} from './file'

const rain: ThemeFile = {
  name: 'Rain',
  look: 'dark',
  base: '#101418',
  text: '#dfe6ee',
  accent: '#79b8ff',
  wallpaper: {
    program: 'rain.glsl',
    still: '#0b0d10',
    shade: 40,
    sliders: { rain: { label: 'Rain', min: 0, max: 1, value: 0.5 } },
  },
}
const read = (file: ThemeFile) =>
  readTheme(
    {
      id: 'rain',
      file: 'theme.json',
      source: JSON.stringify(file),
      programs: { 'rain.glsl': 'vec3 paint(vec2 uv, vec2 px, float t) { return base; }' },
      pictures: [],
    },
    '1',
  )

describe('a theme’s file while it is edited', () => {
  it('is only a file when it can be read as one', () => {
    expect(fileOf('{ "name": "Rain" }')).toEqual({ name: 'Rain' })
    for (const text of ['{ "name": ', '[]', '7', '']) expect(fileOf(text), text).toBeUndefined()
  })

  it('changes one value and leaves whatever stands beside it', () => {
    const noted: ThemeFile = { ...rain, note: 'written by hand' }
    expect(withSeed(noted, 'dark', 'accent', '#ff8800')).toEqual({ ...noted, accent: '#ff8800' })
    expect(noted['accent']).toBe('#79b8ff')
  })

  it('writes into the block a look has of its own', () => {
    const both = { name: 'Both', look: 'both', dark: { base: '#101418' }, light: {} }
    expect(withSeed(both, 'light', 'base', '#ffffff')).toEqual({
      ...both,
      light: { base: '#ffffff' },
    })
  })

  it('lets go of the surfaces it was copied with once the page is another one', () => {
    const pines = builtInTheme('pines')!.sides.dark!.colours
    const bands = Object.fromEntries(
      Object.entries(pines).filter(([name]) => name.startsWith('band-')),
    )
    const copy: ThemeFile = { ...rain, colors: { ...pines, card: '#123456' } }
    // A colour somebody chose stays; what came with the copy was made for its page.
    expect(withSeed(copy, 'dark', 'base', '#201010')['colors']).toEqual({
      ...bands,
      card: '#123456',
    })
    expect(withSeed(copy, 'dark', 'text', '#ffffff')['colors']).toEqual(copy['colors'])
    // New chat's bands go on from the accent.
    expect(withSeed(copy, 'dark', 'accent', '#ff8800')['colors']).toEqual({
      sidebar: pines['sidebar'],
      card: '#123456',
    })
  })

  it('takes a colour by its name, and gives it back to the theme', () => {
    const one = withColour(rain, 'dark', 'bubble', '#332211')
    expect(one['colors']).toEqual({ bubble: '#332211' })
    expect(withColour(one, 'dark', 'bubble', undefined)).toEqual(rain)
  })

  it('keeps a plain ground the colour of the page', () => {
    const plain = { ...rain, wallpaper: { color: '#101418' } }
    expect(valueOf(withSeed(plain, 'dark', 'base', '#201010'), 'dark', 'wallpaper')).toEqual({
      color: '#201010',
    })
  })

  it('says nothing about what is as the app has it', () => {
    expect(withCorners(withCorners(rain, 0.4), 1)).toEqual(rain)
    const fonts = withFont(withFont(rain, 'interface', 'Inter'), 'code', 'Menlo')
    expect(fonts['fonts']).toEqual({ interface: 'Inter', code: 'Menlo' })
    expect(withFont(withFont(fonts, 'interface', undefined), 'code', undefined)).toEqual(rain)
  })

  it('moves a slider and the shade, and nothing for a slider that is not there', () => {
    const moved = withWallpaperValue(rain, 'dark', { slider: 'rain', value: 0.9 })
    expect(
      read(withWallpaperValue(moved, 'dark', { shade: 70 })).sides.dark?.wallpaper,
    ).toMatchObject({ shade: 70, sliders: [{ name: 'rain', value: 0.9 }] })
    expect(withWallpaperValue(rain, 'dark', { slider: 'snow', value: 1 })).toBe(rain)
  })

  it('lets New chat’s bands stand in place of the wallpaper, and says nothing when it leads', () => {
    const bands = withWallpaperValue(rain, 'dark', { leads: false })
    expect(read(bands).sides.dark?.wallpaper).toMatchObject({ leads: false })
    expect(withWallpaperValue(bands, 'dark', { leads: true })).toEqual(rain)
    expect(withGrain(withGrain(rain, 2), 1)).toEqual(rain)
  })

  it('takes another wallpaper for every look, also from one that stood over both', () => {
    const both = { ...withBothLooks(rain, 'dark', read(rain).sides.dark!), wallpaper: { shade: 9 } }
    const next = withWallpaper(both, ['dark', 'light'], (look) => ({ color: look }))
    expect(next['wallpaper']).toBeUndefined()
    expect(wallpaperIn(next, 'dark')).toEqual({ color: 'dark' })
    expect(wallpaperIn(next, 'light')).toEqual({ color: 'light' })
  })

  it('makes the other look from the one there is, which stays exactly as it was', () => {
    const theme = read(withBothLooks(rain, 'dark', read(rain).sides.dark!))
    expect(theme.problems).toEqual([])
    expect(Object.keys(theme.sides)).toEqual(['dark', 'light'])
    expect(theme.sides.dark).toEqual(read(rain).sides.dark)
    expect(theme.sides.light?.wallpaper).toMatchObject({ kind: 'program', shade: 40 })
    // Its own still colour was a dark one.
    expect(theme.sides.light?.wallpaper?.still).toBe(theme.sides.light?.base)
  })
})
