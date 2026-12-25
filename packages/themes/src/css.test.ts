import { describe, expect, it } from 'vitest'
import { fontStack, paintOf, terminalColours, themeCss } from './css.js'
import { readTheme } from './schema.js'

const theme = (more: Record<string, unknown> = {}) =>
  readTheme(
    {
      id: 'tokyo',
      file: 'tokyo.json',
      source: JSON.stringify({
        name: 'Tokyo',
        look: 'dark',
        base: '#1a1b26',
        text: '#c0caf5',
        accent: '#7aa2f7',
        ...more,
      }),
    },
    'v',
  )

describe('a theme’s sheet', () => {
  it('is empty for the app’s own look', () => {
    expect(themeCss([undefined, undefined])).toBe('')
    expect(paintOf(theme(), 'light')).toBeUndefined()
  })

  it('only speaks for its own look', () => {
    const css = themeCss([paintOf(theme(), 'dark')])
    const selectors = [...css.matchAll(/^(\S.*) \{$/gm)].map((match) => match[1]!)
    expect(selectors.length).toBeGreaterThan(4)
    // But for its text colours by the look's name, which the start page needs in the other as well.
    const scoped = selectors.filter((selector) => selector !== ':root')
    expect(scoped).toHaveLength(selectors.length - 1)
    for (const selector of scoped) expect(selector).toMatch(/^:root\[data-theme='dark'\]/)
    expect(/^:root \{\n([^}]*)\}/m.exec(css)?.[1]).toBe(
      `  --th-text-dark: #c0caf5;\n  --th-faint-dark: ${paintOf(theme(), 'dark')!.colours['text-faint']};\n`,
    )
    expect(css).toContain('--nd-main-bg: #1a1b26;')
    expect(css).toContain('--yl-ink-rgb: 192 202 245;')
    expect(css).toMatch(/:not\(\[data-material\]\) body \{\n {2}background: #/)
  })

  it('sets the ink of a selection once, not on every element', () => {
    const css = themeCss([paintOf(theme(), 'dark'), paintOf(theme({ look: 'light' }), 'light')])
    expect(css.match(/\S*[ ]?::selection/g)).toEqual([
      ":root[data-theme='dark']::selection",
      ":root[data-theme='light']::selection",
    ])
  })

  it('leaves the prompt bar its shape when corners change', () => {
    const css = themeCss([paintOf(theme({ corners: 0.5 }), 'dark')])
    expect(css).toMatch(/\.nd\.nd\.nd \{\n {2}--yl-r-control: 4px;\n {2}--yl-r-panel: 9px;/)
    expect(css).toMatch(/\.yl-chat \{\n {2}--yl-r-control: 8px;\n {2}--yl-r-panel: 18px;/)
    expect(css).toMatch(/@supports \(corner-shape: squircle\) \{[\s\S]*--yl-r-panel: 13px/)
    expect(css).toContain('--th-round: 0.5;')
    expect(themeCss([paintOf(theme(), 'dark')])).not.toMatch(/--yl-r-|--th-round/)
  })

  it('marks what is open with the accent once it draws lines around things', () => {
    const on = (more = {}) => themeCss([paintOf(theme(more), 'dark')])
    expect(on()).toContain('--th-frame-on: transparent;')
    expect(on({ colors: { frame: '#888888' } })).toContain('--th-frame-on: #7aa2f7;')
  })

  it('gives the prompt bar’s hint a colour that reads', () => {
    const paint = paintOf(theme(), 'dark')!
    expect(themeCss([paint])).toContain(`--yl-chat-hint: ${paint.colours['text-faint']};`)
  })

  it('takes fonts by name with the app’s own behind them', () => {
    const css = themeCss([
      paintOf(theme({ fonts: { interface: 'Aptos', code: 'JetBrains Mono' } }), 'dark'),
    ])
    expect(css).toContain('--font-ui: "Aptos", ui-sans-serif')
    expect(css).toContain('--font-mono: "JetBrains Mono", \'Geist Mono Variable\'')
    expect(fontStack('code', 'A"; } * { display: none')).not.toMatch(/[;{}*]/)
  })

  it('holds nothing but colours, sizes and names, balanced', () => {
    const css = themeCss([paintOf(theme({ corners: 2, fonts: { code: 'X' } }), 'dark')])
    expect(css.split('{').length).toBe(css.split('}').length)
    expect(css).not.toMatch(/url|@import|expression|undefined|NaN|<|\\/)
  })
})

it('gives the terminal all its colours', () => {
  const colours = terminalColours(
    paintOf(theme({ colors: { 'terminal-red': '#ff6b81' } }), 'dark')!.colours,
  )
  expect(colours.red).toBe('#ff6b81')
  for (const value of Object.values(colours)) expect(value).toMatch(/^#[0-9a-f]{6,8}$/)
})
