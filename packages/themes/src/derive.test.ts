import { describe, expect, it } from 'vitest'
import { contrast, hex, over, parseColour, toLch } from './color.js'
import { BODY, deriveTheme, OFF, QUIET, SEEN, type ThemeSeeds } from './derive.js'
import { COLOUR_NAMES, kindOf } from './names.js'
import { SYNTAX_SEEDS } from './syntax.js'

const at = (text: string) => parseColour(text)!
const on = (front: string, ground: string) => contrast(at(front), at(ground))

const DARK = {
  syntax: SYNTAX_SEEDS.dark,
  tokyo: { base: '#1a1b26', text: '#c0caf5', accent: '#7aa2f7' },
  black: { base: '#000000', text: '#ffffff', accent: '#ff2d55' },
  forest: { base: '#0f1a14', text: '#d7e4da', accent: '#e0a458' },
  plum: { base: '#2a1130', text: '#f3dff2', accent: '#8a2be2' },
  mid: { base: '#4a4a55', text: '#ffffff', accent: '#ffd166' },
  yellow: { base: '#15130a', text: '#efe9d2', accent: '#ffff00' },
} satisfies Record<string, ThemeSeeds>
const LIGHT = {
  syntax: SYNTAX_SEEDS.light,
  paper: { base: '#faf6ee', text: '#3a3228', accent: '#b4552d' },
  mint: { base: '#e8f5ef', text: '#17352a', accent: '#00a878' },
  rose: { base: '#f6d9de', text: '#4a1524', accent: '#e11d48' },
  grey: { base: '#c9ccd3', text: '#1b1d22', accent: '#2f5bea' },
  sun: { base: '#fffbe6', text: '#403800', accent: '#ffd400' },
} satisfies Record<string, ThemeSeeds>
const EVERY = [
  ...Object.entries(DARK).map(([name, seeds]) => ['dark', name, seeds] as const),
  ...Object.entries(LIGHT).map(([name, seeds]) => ['light', name, seeds] as const),
]

describe('every colour of a theme from three', () => {
  it.each(EVERY)('reads everywhere: %s %s', (look, _name, seeds) => {
    const { colours } = deriveTheme(look, seeds)
    for (const name of COLOUR_NAMES) expect(parseColour(colours[name]), name).toBeDefined()
    const pages = ['base', 'sidebar', 'card', 'prompt', 'menu'] as const
    const surfaces = COLOUR_NAMES.filter((name) => kindOf(name) === 'surface')
    for (const ground of surfaces) {
      if (ground !== 'terminal') {
        expect(on(colours.text, colours[ground]), `text on ${ground}`).toBeGreaterThanOrEqual(BODY)
        expect(on(colours['text-strong'], colours[ground]), ground).toBeGreaterThanOrEqual(BODY)
      }
    }
    for (const ground of pages) {
      for (const name of [
        'text-soft',
        'text-faint',
        'warning',
        'error',
        'added',
        'removed',
      ] as const)
        expect(on(colours[name], colours[ground]), `${name} on ${ground}`).toBeGreaterThanOrEqual(
          BODY,
        )
      for (const name of ['accent', 'focus', 'attention'] as const)
        expect(on(colours[name], colours[ground]), `${name} on ${ground}`).toBeGreaterThanOrEqual(
          QUIET,
        )
    }
    for (const ground of ['base', 'sidebar', 'card', 'code'] as const)
      expect(on(colours['text-off'], colours[ground]), ground).toBeGreaterThanOrEqual(OFF)
    for (const fill of ['added-fill', 'removed-fill'] as const)
      expect(on(colours[fill], colours.code), fill).toBeGreaterThanOrEqual(SEEN)
    for (const name of COLOUR_NAMES) {
      const kind = kindOf(name)
      if (kind === 'code')
        for (const ground of ['base', 'code', 'added-fill', 'removed-fill'] as const)
          expect(on(colours[name], colours[ground]), `${name} on ${ground}`).toBeGreaterThanOrEqual(
            BODY,
          )
      if (kind === 'code-quiet')
        expect(on(colours[name], colours.code), name).toBeGreaterThanOrEqual(QUIET)
      if (kind === 'terminal')
        expect(on(colours[name], colours.terminal), name).toBeGreaterThanOrEqual(BODY)
      if (kind === 'terminal-quiet')
        expect(on(colours[name], colours.terminal), name).toBeGreaterThanOrEqual(QUIET)
    }
    expect(on(colours['on-accent'], colours.accent)).toBeGreaterThanOrEqual(BODY)
    expect(on(colours['on-ink'], colours.text)).toBeGreaterThanOrEqual(BODY)
    const selected = hex(over(at(colours.selection), at(colours.base)))
    expect(on(colours.text, selected)).toBeGreaterThanOrEqual(BODY)
  })

  it.each(EVERY)('keeps the order of the surfaces: %s %s', (look, _name, seeds) => {
    const { colours } = deriveTheme(look, seeds)
    const l = (name: keyof typeof colours) => toLch(at(colours[name])).l
    if (look === 'dark') {
      expect(l('sidebar')).toBeLessThanOrEqual(l('base'))
      expect(l('base')).toBeLessThan(l('card'))
      expect(l('card')).toBeLessThan(l('menu'))
      expect(l('menu')).toBeLessThan(l('edge'))
    } else {
      expect(l('card')).toBeGreaterThanOrEqual(l('base'))
      expect(l('sidebar')).toBeLessThan(l('base'))
      expect(l('edge')).toBeLessThan(l('sidebar'))
    }
  })

  it.each(EVERY)('has the terminal on the panel’s own colour: %s %s', (look, _name, seeds) => {
    const { colours } = deriveTheme(look, seeds)
    expect(colours.terminal).toBe(colours.base)
    // One the theme chose stays, and its words are moved to it.
    const own = deriveTheme(look, { ...seeds, colours: { terminal: '#0e0f17' } }).colours
    expect(own.terminal).toBe('#0e0f17')
    expect(on(own['terminal-text'], own.terminal)).toBeGreaterThanOrEqual(BODY)
  })

  it('steps evenly whatever the hue', () => {
    const rise = (base: string) => {
      const { colours } = deriveTheme('dark', { base, text: '#ffffff', accent: '#ffffff' })
      return toLch(at(colours.card)).l - toLch(at(colours.base)).l
    }
    const rises = ['#131313', '#1d1030', '#0d1f12', '#24110f', '#101b2e'].map(rise)
    expect(Math.max(...rises) - Math.min(...rises)).toBeLessThan(0.012)
  })

  it('gives the app’s own look back from its own three, near enough that nobody could tell', () => {
    const near = (look: 'dark' | 'light', name: string, own: string, least = 0.022) => {
      const { colours } = deriveTheme(look, SYNTAX_SEEDS[look])
      const made = toLch(at(colours[name as 'card']))
      expect(Math.abs(made.l - toLch(at(own)).l), `${look} ${name}`).toBeLessThan(least)
    }
    near('dark', 'sidebar', '#090909')
    near('dark', 'card', '#1c1c1e')
    near('dark', 'menu', '#1f1f21')
    near('dark', 'menu-tray', '#19191a')
    near('dark', 'tray', '#171718')
    near('dark', 'selected', '#232325')
    near('dark', 'edge', '#262628')
    near('dark', 'text-soft', '#9a9a9d')
    near('dark', 'text-strong', '#f4f4f5')
    near('dark', 'added', '#55c07f')
    near('dark', 'removed', '#ee7064')
    near('light', 'sidebar', '#f3f4f6')
    near('light', 'card', '#ffffff')
    near('light', 'menu-tray', '#ebebed')
    near('light', 'selected', '#e5e7eb')
    near('light', 'edge', '#dcdde2')
    // Darker than the app's: it also reads at 4.5 on the tint of its own line.
    near('light', 'added', '#2f8a4e', 0.1)
  })

  it('makes the quietest words stronger than the app’s own, and nothing louder than the text', () => {
    for (const look of ['dark', 'light'] as const) {
      const { colours } = deriveTheme(look, SYNTAX_SEEDS[look])
      const away = (name: keyof typeof colours) => on(colours[name], colours.base)
      expect(away('text-off')).toBeLessThan(away('text-faint'))
      expect(away('text-faint')).toBeLessThan(away('text-soft'))
      expect(away('text-soft')).toBeLessThan(away('text'))
    }
  })

  it('needs no correction for the app’s own three', () => {
    expect(deriveTheme('dark', SYNTAX_SEEDS.dark).corrections).toEqual([])
    expect(deriveTheme('light', SYNTAX_SEEDS.light).corrections).toEqual([])
  })
})

describe('what a theme is known by in a chat', () => {
  const hueOf = (text: string) => toLch(at(text)).h
  const angle = (a: string, b: string) => Math.abs(((hueOf(a) - hueOf(b) + 540) % 360) - 180)
  const coloured = EVERY.filter(([, name]) => name !== 'syntax')

  it.each(coloured)('keywords, strings, numbers and types apart: %s %s', (look, _name, seeds) => {
    const { colours } = deriveTheme(look, seeds)
    const words = ['code-keyword', 'code-string', 'code-number', 'code-type'] as const
    for (const [i, one] of words.entries())
      for (const other of words.slice(i + 1))
        expect(angle(colours[one], colours[other]), `${one} ${other}`).toBeGreaterThanOrEqual(38)
  })

  it.each(coloured)('the person’s words lie on the accent: %s %s', (look, _name, seeds) => {
    const { colours } = deriveTheme(look, seeds)
    expect(on(colours.bubble, colours.base)).toBeGreaterThan(1.05)
    expect(on(colours.text, colours.bubble)).toBeGreaterThanOrEqual(BODY)
    expect(on(colours['text-soft'], colours.bubble)).toBeGreaterThanOrEqual(BODY)
  })

  it('gives a grey page the accent’s breath in the sidebar, and a grey theme none', () => {
    const { colours } = deriveTheme('dark', { base: '#111111', text: '#eee', accent: '#ff6a2b' })
    expect(toLch(at(colours.sidebar)).c).toBeGreaterThan(0.01)
    expect(angle(colours.sidebar, '#ff6a2b')).toBeLessThan(25)
    expect(toLch(at(deriveTheme('dark', SYNTAX_SEEDS.dark).colours.sidebar)).c).toBeLessThan(0.004)
  })

  it('draws no lines around things unless it asks for them', () => {
    expect(deriveTheme('dark', DARK.tokyo).colours.frame).toBe('#00000000')
    const lined = deriveTheme('dark', { ...DARK.tokyo, colours: { frame: '#8a8a8a' } })
    expect(lined.colours.frame).toBe('#8a8a8a')
  })
})

describe('what a theme sets itself', () => {
  it('is kept as it is while it reads', () => {
    const { colours, corrections } = deriveTheme('dark', {
      ...DARK.tokyo,
      colours: { card: '#1f2335', 'code-string': '#b4e07f', line: '#ffffff14' },
    })
    expect(colours.card).toBe('#1f2335')
    expect(colours['code-string']).toBe('#b4e07f')
    expect(colours.line).toBe('#ffffff14')
    expect(corrections).toEqual([])
  })

  it('is moved until it reads, and named with what it was', () => {
    const { colours, corrections } = deriveTheme('dark', {
      base: '#14161f',
      text: '#4a5070',
      accent: '#7aa2f7',
      colours: { 'text-soft': '#333850' },
    })
    expect(on(colours.text, colours.menu)).toBeGreaterThanOrEqual(BODY)
    expect(corrections.map((one) => one.key)).toEqual(expect.arrayContaining(['text', 'text-soft']))
    const text = corrections.find((one) => one.key === 'text')!
    expect(text.from).toBe('#4a5070')
    expect(text.to).toBe(colours.text)
    expect(text.reason).toMatch(/4\.5/)
  })

  it('gives way when it is a ground the text cannot read on', () => {
    const { colours, corrections } = deriveTheme('dark', {
      ...DARK.tokyo,
      colours: { card: '#c8d0f0' },
    })
    expect(on(colours.text, colours.card)).toBeGreaterThanOrEqual(BODY)
    expect(corrections.find((one) => one.key === 'card')?.from).toBe('#c8d0f0')
    expect(corrections.find((one) => one.key === 'text')).toBeUndefined()
  })

  it('may not be see-through where words sit on it', () => {
    const { colours, corrections } = deriveTheme('dark', {
      ...DARK.tokyo,
      colours: { menu: '#ffffff10' },
    })
    expect(colours.menu).toHaveLength(7)
    expect(corrections.map((one) => one.key)).toContain('menu')
  })

  it('takes a light page for a dark look back to where it is dark', () => {
    const { colours, corrections } = deriveTheme('dark', {
      base: '#ffffff',
      text: '#ffffff',
      accent: '#0000ff',
    })
    expect(toLch(at(colours.base)).l).toBeLessThan(0.5)
    expect(on(colours.text, colours.card)).toBeGreaterThanOrEqual(BODY)
    expect(corrections[0]?.key).toBe('base')
  })
})

it('is the same theme every time', () => {
  expect(deriveTheme('dark', DARK.tokyo)).toEqual(deriveTheme('dark', DARK.tokyo))
})
