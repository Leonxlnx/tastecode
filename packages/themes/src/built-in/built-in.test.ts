import { THEME_LOOKS, ThemeSchema } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { contrast, over, parseColour, type Rgb } from '../color.js'
import { deriveTheme } from '../derive.js'
import { COLOUR_NAMES, kindOf, type ColourName } from '../names.js'
import { BUILT_IN_THEME_IDS, builtInTheme, builtInThemes, isBuiltInTheme } from './index.js'

const colour = (value: string): Rgb => parseColour(value)!

describe('the themes that ship with the app', () => {
  it('are eight, the app’s own first, each a whole theme without a problem', () => {
    const all = builtInThemes()
    expect(all).toHaveLength(8)
    expect(all[0]!.id).toBe('syntax')
    for (const theme of all) {
      expect(theme.problems, theme.name).toEqual([])
      expect(ThemeSchema.safeParse(theme).success, theme.name).toBe(true)
      expect(Object.keys(theme.sides).length, theme.name).toBeGreaterThan(0)
    }
    expect(new Set(all.map((theme) => theme.name)).size).toBe(8)
  })

  it('bring a wallpaper that runs, with something to move in it', () => {
    for (const theme of builtInThemes().slice(1))
      for (const look of THEME_LOOKS) {
        const wallpaper = theme.sides[look]?.wallpaper
        if (!theme.sides[look]) continue
        expect(wallpaper?.kind, theme.name).toBe('program')
        if (wallpaper?.kind !== 'program') continue
        expect(theme.programs[wallpaper.program], theme.name).toContain('vec3 paint(')
        expect(wallpaper.sliders.length, theme.name).toBeGreaterThan(1)
      }
  })

  it('are read once, and known by their id alone', () => {
    expect(builtInTheme('pines')).toBe(builtInTheme('pines'))
    expect(builtInTheme('constructor')).toBeUndefined()
    expect(isBuiltInTheme('pines')).toBe(true)
    expect(isBuiltInTheme('my-pines')).toBe(false)
    expect(BUILT_IN_THEME_IDS).toContain('syntax')
  })
})

/** WCAG AAA: 7 to 1 for text, and 4.5 for what is not text (the standard asks 3). */
describe('High contrast', () => {
  const theme = builtInTheme('high-contrast')!
  it.each(THEME_LOOKS)('reads at 7 to 1 on every surface, %s', (look) => {
    const { colours, corrections } = deriveTheme(look, theme.sides[look]!)
    expect(corrections).toEqual([])
    const surfaces = COLOUR_NAMES.filter((name) => kindOf(name) === 'surface')
    const under = (name: 'base' | ColourName) => colour(colours[name])
    // What the pointer lays over a surface is still a surface.
    const grounds = (['base', ...surfaces] as const).flatMap((name) => [
      under(name),
      over(colour(colours.hover), under(name)),
    ])
    const words = [
      'text',
      'text-strong',
      'text-soft',
      'text-faint',
      'error',
      'warning',
      'added',
      'removed',
    ] as const
    for (const word of words)
      for (const ground of grounds)
        expect(contrast(colour(colours[word]), ground), word).toBeGreaterThanOrEqual(7)
    // The numbers beside the lines of a diff, over what tints a line added or removed (panel.css).
    const tinted = (['added', 'removed'] as const).map((name) =>
      over({ ...colour(colours[name]), a: 0.08 }, under('code')),
    )
    for (const ground of [under('code'), under('base'), ...tinted])
      expect(contrast(colour(colours['text-off']), ground), 'text-off').toBeGreaterThanOrEqual(7)
    for (const name of COLOUR_NAMES.filter((one) => one.startsWith('code-')))
      expect(contrast(colour(colours[name]), under('code')), name).toBeGreaterThanOrEqual(7)
    for (const name of COLOUR_NAMES.filter((one) =>
      /^terminal-(?!selection|cursor|black)/.test(one),
    ))
      expect(contrast(colour(colours[name]), under('terminal')), name).toBeGreaterThanOrEqual(7)
    expect(contrast(colour(colours['on-accent']), colour(colours.accent))).toBeGreaterThanOrEqual(7)
    expect(contrast(colour(colours['on-ink']), colour(colours.text))).toBeGreaterThanOrEqual(7)
    for (const name of ['accent', 'focus', 'attention', 'outline', 'prompt-edge'] as const)
      for (const ground of grounds)
        expect(contrast(colour(colours[name]), ground), name).toBeGreaterThanOrEqual(4.5)
  })
})
