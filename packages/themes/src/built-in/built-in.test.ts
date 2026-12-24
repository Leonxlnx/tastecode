import { THEME_LOOKS, ThemeSchema } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { contrast, over, parseColour, toLch, type Rgb } from '../color.js'
import { BODY, deriveTheme, OFF, QUIET, SEEN } from '../derive.js'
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

  it('come in both looks, so none of them turns a light window dark', () => {
    for (const theme of builtInThemes())
      expect(Object.keys(theme.sides), theme.name).toEqual(['dark', 'light'])
  })

  it('are read once, and known by their id alone', () => {
    expect(builtInTheme('pines')).toBe(builtInTheme('pines'))
    expect(builtInTheme('constructor')).toBeUndefined()
    expect(isBuiltInTheme('pines')).toBe(true)
    expect(isBuiltInTheme('my-pines')).toBe(false)
    expect(BUILT_IN_THEME_IDS).toContain('syntax')
  })
})

const angle = (a: Rgb, b: Rgb) => Math.abs(((toLch(a).h - toLch(b).h + 540) % 360) - 180)

describe.each(
  builtInThemes()
    .slice(1)
    .flatMap((theme) => THEME_LOOKS.map((look) => [theme.name, look, theme] as const)),
)('%s, %s', (_name, look, theme) => {
  const { colours } = deriveTheme(look, theme.sides[look]!)
  const at = (name: 'base' | 'text' | 'accent' | ColourName) => colour(colours[name])

  it('lets its quiet words be read, and the numbers beside code', () => {
    for (const ground of ['base', 'sidebar', 'selected', 'card', 'prompt', 'menu'] as const)
      for (const word of ['text-soft', 'text-faint'] as const)
        expect(contrast(at(word), at(ground)), `${word} on ${ground}`).toBeGreaterThanOrEqual(BODY)
    expect(contrast(at('text-soft'), at('bubble'))).toBeGreaterThanOrEqual(BODY)
    expect(contrast(at('text-off'), at('code'))).toBeGreaterThanOrEqual(OFF)
  })

  it('shows what changed at once, with code that reads on it', () => {
    for (const mark of ['added', 'removed'] as const) {
      const fill = at(`${mark}-fill`)
      expect(contrast(fill, at('code')), mark).toBeGreaterThanOrEqual(SEEN)
      expect(contrast(at(mark), fill), mark).toBeGreaterThanOrEqual(BODY)
      for (const name of COLOUR_NAMES.filter((one) => kindOf(one) === 'code'))
        expect(contrast(at(name), fill), `${name} on ${mark}`).toBeGreaterThanOrEqual(BODY)
    }
  })

  it('has its terminal on the panel’s own colour, with all of its colours to be read there', () => {
    expect(colours.terminal).toBe(colours.base)
    for (const name of COLOUR_NAMES.filter((one) => /^terminal-(?!selection|cursor)/.test(one))) {
      // Black is a ground on a dark look, and the greys are quiet words.
      if (name === 'terminal-black' && look === 'dark') continue
      const least = kindOf(name) === 'terminal-quiet' ? QUIET : BODY
      expect(contrast(at(name), at('terminal')), name).toBeGreaterThanOrEqual(least)
    }
  })

  it('keeps keywords, strings and numbers apart by their hue', () => {
    const [keyword, string, number] = (['code-keyword', 'code-string', 'code-number'] as const).map(
      at,
    ) as [Rgb, Rgb, Rgb]
    expect(angle(keyword, string)).toBeGreaterThanOrEqual(40)
    expect(angle(keyword, number)).toBeGreaterThanOrEqual(40)
    expect(angle(string, number)).toBeGreaterThanOrEqual(40)
  })

  it('is seen in a chat: its sidebar, the person’s words and the chosen row are its own', () => {
    if (theme.id === 'high-contrast') {
      expect(contrast(at('frame'), at('base'))).toBeGreaterThanOrEqual(3)
      return
    }
    expect(contrast(at('bubble'), at('base'))).toBeGreaterThanOrEqual(1.15)
    expect(contrast(at('selected'), at('sidebar'))).toBeGreaterThanOrEqual(1.08)
    expect(toLch(at('bubble')).c).toBeGreaterThan(0.018)
    expect(toLch(at('sidebar')).c).toBeGreaterThan(0.003)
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
    // The numbers beside the lines of a diff; those of a changed line have its mark's colour.
    const tinted = (['added', 'removed'] as const).map((name) => under(`${name}-fill`))
    for (const ground of [under('code'), under('base')])
      expect(contrast(colour(colours['text-off']), ground), 'text-off').toBeGreaterThanOrEqual(7)
    for (const [at, name] of (['added', 'removed'] as const).entries())
      expect(contrast(colour(colours[name]), tinted[at]!), name).toBeGreaterThanOrEqual(7)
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
