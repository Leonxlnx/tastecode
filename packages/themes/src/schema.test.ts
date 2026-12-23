import { ThemeSchema } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  isPictureFile,
  isProgramFile,
  isThemeId,
  namedFiles,
  readTheme,
  themeId,
} from './schema.js'
import { SYNTAX_THEME } from './syntax.js'

const read = (value: unknown, more: Partial<Parameters<typeof readTheme>[0]> = {}) =>
  readTheme(
    {
      id: 'rain',
      file: 'theme.json',
      source: typeof value === 'string' ? value : JSON.stringify(value),
      ...more,
    },
    'v1',
  )
const TOKYO = {
  name: 'Tokyo rain',
  look: 'dark',
  base: '#1a1b26',
  text: '#c0caf5',
  accent: '#7aa2f7',
}
const PAINT = 'vec3 paint(vec2 uv, vec2 px, float t) { return base; }'

describe('a theme’s file', () => {
  it('needs only a name, a look and three colours', () => {
    const theme = read(TOKYO)
    expect(theme.problems).toEqual([])
    expect(theme.name).toBe('Tokyo rain')
    expect(theme.sides.dark).toEqual({
      base: '#1a1b26',
      text: '#c0caf5',
      accent: '#7aa2f7',
      colours: {},
    })
    expect(theme.sides.light).toBeUndefined()
    expect(ThemeSchema.parse(theme)).toEqual(theme)
  })

  it('has a block for each look when it has both, over what stands at the top', () => {
    const theme = read({
      name: 'Two',
      look: 'both',
      accent: '#ff5f00',
      colors: { focus: '#ffffff' },
      dark: { base: '#101014', text: '#eeeeee' },
      light: { base: '#fafafa', text: '#202020', accent: '#b34300', colors: { focus: '#000000' } },
    })
    expect(theme.problems).toEqual([])
    expect(theme.sides.dark?.accent).toBe('#ff5f00')
    expect(theme.sides.dark?.colours).toEqual({ focus: '#ffffff' })
    expect(theme.sides.light?.accent).toBe('#b34300')
    expect(theme.sides.light?.colours).toEqual({ focus: '#000000' })
  })

  it('keeps what is right and names what is not, by key', () => {
    const theme = read({
      ...TOKYO,
      accent: 'blurple',
      corner: 1,
      corners: 9,
      fonts: { interface: 'Inter"; }', code: 'JetBrains Mono' },
      colors: { card: '#1f2335', crad: '#1f2335', line: 3 },
    })
    expect(theme.sides.dark?.base).toBe('#1a1b26')
    expect(theme.sides.dark?.colours).toEqual({ card: '#1f2335' })
    expect(theme.fonts).toEqual({ code: 'JetBrains Mono' })
    expect(theme.corners).toBeUndefined()
    const keys = theme.problems.map((one) => one.key)
    expect(keys.toSorted()).toEqual(
      ['accent', 'colors.crad', 'colors.line', 'corner', 'corners', 'fonts.interface'].toSorted(),
    )
    expect(theme.problems.find((one) => one.key === 'colors.crad')?.reason).toContain('"card"')
    expect(theme.problems.find((one) => one.key === 'corner')?.reason).toContain('"corners"')
    expect(theme.problems.every((one) => one.kind === 'error' && one.file === 'theme.json')).toBe(
      true,
    )
  })

  it('names what it had to correct', () => {
    const theme = read({ ...TOKYO, text: '#3a3f5c' })
    expect(theme.sides.dark?.text).toBe('#3a3f5c')
    const fix = theme.problems.find((one) => one.key === 'text')
    expect(fix?.kind).toBe('corrected')
    expect(fix?.reason).toMatch(/^#3a3f5c became #[0-9a-f]{6}\. /)
  })

  it.each([
    '',
    '{',
    '[]',
    '3',
    'null',
    '"x"',
    '{"name": 3}',
    '{"dark": 4, "light": []}',
    '{"look":"both"}',
  ])('never throws: %s', (source) => {
    const theme = read(source)
    expect(theme.problems.length).toBeGreaterThan(0)
    expect(ThemeSchema.safeParse(theme).success).toBe(true)
  })

  it('has no looks when it cannot be read at all, and says where it broke', () => {
    const theme = read('{\n  "name": "Slow rain"\n  "base": "#000"\n}')
    expect(theme).toMatchObject({ name: 'Slow rain', sides: {} })
    expect(theme.problems[0]?.reason).toMatch(/^It is not valid JSON: .*line 3/)
  })

  it('compares no more names than it tells of, and none longer than a name is', () => {
    const colors = Object.fromEntries(
      Array.from({ length: 4_500 }, (_, i) => [`cardd${i}`, '#fff']),
    )
    const many = read({ ...TOKYO, colors: { ...colors, card: '#1f2335' } })
    expect(many.problems).toHaveLength(100)
    expect(many.sides.dark?.colours).toEqual({ card: '#1f2335' })
    const long = read({ ...TOKYO, colors: { ['card'.repeat(15_000)]: '#fff' } })
    expect(long.problems[0]?.reason).toBe('No such colour.')
  })

  it('reads a value however deep it goes', () => {
    const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`
    const theme = read(`{"name":"x","text":"#eee","accent":"#f00","base":${deep}}`)
    expect(theme.problems[0]?.reason).toContain('A list is not a colour')
  })

  it('has no way into Object.prototype', () => {
    const theme = read(
      '{"name":"x","base":"#101010","text":"#eee","accent":"#f00","colors":{"__proto__":"#fff","constructor":"#fff"}}',
    )
    expect(theme.sides.dark?.colours).toEqual({})
    expect(theme.problems).toHaveLength(2)
  })
})

describe('its wallpaper', () => {
  const program = {
    ...TOKYO,
    wallpaper: {
      program: 'rain.glsl',
      still: '#0b0d16',
      shade: 55,
      sliders: {
        rain: { label: 'Rain', min: 0, max: 2, step: 0.1, value: 1 },
        glow: { min: 0, max: 1 },
      },
    },
  }

  it('is a program with its sliders', () => {
    const theme = read(program, { programs: { 'rain.glsl': PAINT } })
    expect(theme.problems).toEqual([])
    expect(theme.programs).toEqual({ 'rain.glsl': PAINT })
    expect(theme.sides.dark?.wallpaper).toEqual({
      kind: 'program',
      program: 'rain.glsl',
      still: '#0b0d16',
      shade: 55,
      sliders: [
        { name: 'rain', label: 'Rain', min: 0, max: 2, step: 0.1, value: 1 },
        { name: 'glow', label: 'Glow', min: 0, max: 1, step: 0.01, value: 0.5 },
      ],
    })
  })

  it('is its still colour when the program may not run, with the program’s own line', () => {
    const theme = read(program, {
      programs: { 'rain.glsl': `${PAINT}\nfloat a() { while (true) {} }` },
    })
    expect(theme.sides.dark?.wallpaper).toEqual({ kind: 'colour', still: '#0b0d16' })
    expect(theme.programs).toEqual({})
    expect(theme.problems[0]).toMatchObject({ file: 'rain.glsl', key: 'line 2', kind: 'error' })
  })

  it('is a picture beside the file, and nothing else', () => {
    const own = { name: 'city.webp', mimeType: 'image/webp', bytes: 12, version: 'p1' } as const
    const theme = read({ ...TOKYO, wallpaper: { picture: 'city.webp' } }, { pictures: [own] })
    expect(theme.sides.dark?.wallpaper).toEqual({
      kind: 'picture',
      picture: 'city.webp',
      still: '#1a1b26',
      shade: 40,
    })
    expect(theme.pictures).toEqual([own])
    for (const name of [
      '../city.webp',
      'C:/city.webp',
      '/etc/x.png',
      'https://x.y/a.png',
      'a\\b.png',
    ])
      expect(read({ ...TOKYO, wallpaper: { picture: name } }).problems[0]?.key).toBe(
        'wallpaper.picture',
      )
    expect(read({ ...TOKYO, wallpaper: { picture: 'none.png' } }).problems[0]?.reason).toContain(
      'none.png',
    )
  })

  it('says a slider’s fault', () => {
    const theme = read(
      {
        ...TOKYO,
        wallpaper: {
          program: 'rain.glsl',
          sliders: { time: { min: 0, max: 1 }, b: { min: 2, max: 1 }, c: 4 },
        },
      },
      { programs: { 'rain.glsl': PAINT } },
    )
    expect(theme.problems.map((one) => one.key)).toEqual([
      'wallpaper.sliders.time',
      'wallpaper.sliders.b',
      'wallpaper.sliders.c',
    ])
  })

  it('takes no slider whose numbers a file or a screen cannot hold', () => {
    const sliders = {
      a: { min: -1.7e308, max: 1.7e308 },
      b: { min: 1e308, max: 1.5e308 },
      c: { min: 0, max: 5e-324 },
      d: { min: 0, max: 1, step: 5e-324 },
      e: { min: 0, max: 1, step: 4 },
    }
    const theme = read(
      { ...TOKYO, wallpaper: { program: 'rain.glsl', sliders } },
      { programs: { 'rain.glsl': PAINT } },
    )
    const wallpaper = theme.sides.dark?.wallpaper
    expect(wallpaper?.kind === 'program' && wallpaper.sliders).toEqual([
      { name: 'd', label: 'D', min: 0, max: 1, step: 0.01, value: 0.5 },
      { name: 'e', label: 'E', min: 0, max: 1, step: 0.01, value: 0.5 },
    ])
    expect(theme.problems).toHaveLength(5)
    // As it comes out of the line to the window.
    expect(ThemeSchema.safeParse(JSON.parse(JSON.stringify(theme))).success).toBe(true)
  })

  it('names only its own files to be read', () => {
    expect(
      namedFiles(
        JSON.stringify({
          wallpaper: { program: 'a.glsl', picture: '../up.png' },
          dark: { wallpaper: { program: '..\\b.glsl', picture: 'ok.png' } },
          light: 4,
        }),
      ),
    ).toEqual({ programs: ['a.glsl'], pictures: ['ok.png'] })
    expect(namedFiles('{')).toEqual({ programs: [], pictures: [] })
  })
})

it('makes an id every file system takes', () => {
  expect(themeId('Tokyo, rainy night')).toBe('tokyo-rainy-night')
  expect(themeId('Über Größe')).toBe('uber-gro-e')
  expect(themeId('夜')).toBe('theme')
  expect(themeId('con')).toBe('theme-con')
  expect(themeId('x'.repeat(39) + ' yes')).toBe('x'.repeat(39))
  for (const bad of ['', 'A', 'a/b', '..', 'nul', 'com1', 'a--b', '-a'])
    expect(isThemeId(bad), bad).toBe(false)
  expect(isProgramFile('nul.glsl')).toBe(false)
  expect(isProgramFile('a..glsl')).toBe(false)
  expect(isPictureFile('a b.png')).toBe(true)
  expect(isPictureFile('.hidden.png')).toBe(false)
})

it('lists the app’s own look as a theme like any other', () => {
  expect(ThemeSchema.parse(SYNTAX_THEME)).toEqual(SYNTAX_THEME)
  const read_ = readTheme({ id: 'copy', file: 'copy.json', source: SYNTAX_THEME.source }, 'v')
  expect(read_.problems).toEqual([])
  expect(read_.sides).toEqual(SYNTAX_THEME.sides)
  expect(read_.problems).toEqual([])
})
