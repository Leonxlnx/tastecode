// @vitest-environment happy-dom
import { SYNTAX_BANDS, SYNTAX_SEEDS, SYNTAX_THEME, THEME_TOKENS, themeCss } from '@harness/themes'
import { describe, expect, it } from 'vitest'
import {
  SCOPES,
  styleFiles,
  tokenRules,
  tokensNow,
  withoutTheme,
  type Look,
} from './css-tokens.test-support'
import before from './syntax-tokens.fixture.json'

/**
 * The app's own look, held to what it was before themes: the fixture has every custom property the
 * stylesheets gave the page, its shell, a menu and the prompt bar then, in both looks. A stylesheet
 * hands a theme a value as `var(--th-line, <the app's own value>)`, and nothing sets a `--th-` name
 * unless a theme is chosen.
 */
const LOOKS = ['dark', 'light'] as const satisfies readonly Look[]
const sheets = styleFiles()
const rules = tokenRules(sheets)

/** Shades of black, and white on a red that no theme changes: right on any ground. */
const NOT_A_THEMES =
  /-shadow$|^--shadow-|^--yl-card-float$|^--yl-seam$|^--on-danger$|^--nd-line-highlight$/

describe('the app’s own look', () => {
  it.each(LOOKS)('has every token as it was before themes, %s', (look) => {
    const now = tokensNow(document, look, rules)
    for (const scope of SCOPES)
      expect(
        Object.fromEntries(
          Object.entries(now[scope]).map(([token, value]) => [token, withoutTheme(value)]),
        ),
        scope,
      ).toEqual(before[look][scope])
  })

  it('is no sheet on the page', () => {
    expect(themeCss([undefined, undefined])).toBe('')
    // Its picture in the gallery and a copy of it need the bands said; the page has them itself.
    expect(SYNTAX_THEME.sides.dark?.colours).toEqual(SYNTAX_BANDS.dark)
  })

  it('is what a copy of it starts from', () => {
    for (const look of LOOKS) {
      const { root, shell } = before[look]
      expect(shell['--nd-main-bg']).toBe(SYNTAX_SEEDS[look].base)
      expect(shell['--nd-text']).toBe(SYNTAX_SEEDS[look].text)
      expect(root['--yl-paper']).toBeDefined()
    }
  })
})

describe('what the stylesheets leave to a theme', () => {
  const used = sheets.flatMap(({ name, css }) =>
    [...css.matchAll(/var\((--th-[\w-]+)\s*(,|\))/g)].map((match) => ({
      name,
      token: match[1]!,
      own: match[2] === ',',
    })),
  )

  it('always has the app’s own value behind it', () => {
    expect(used.length).toBeGreaterThan(50)
    expect(used.filter((one) => !one.own)).toEqual([])
    expect(
      rules.flatMap((rule) => [...rule.tokens.keys()]).filter((t) => t.startsWith('--th-')),
    ).toEqual([])
  })

  it('is set by every theme, and nothing is set for nobody', () => {
    const set = new Set<string>(THEME_TOKENS.root)
    expect(used.map((one) => one.token).filter((token) => !set.has(token))).toEqual([])
    // The terminal, the code editor and diagrams read theirs from the page as well.
    const elsewhere = /^--th-(code-|error$|added$|removed$)/
    const read = new Set(used.map((one) => one.token))
    expect(
      [...set].filter((t) => t.startsWith('--th-') && !read.has(t) && !elsewhere.test(t)),
    ).toEqual([])
  })

  it.each(LOOKS)('is every colour the tokens spell out, %s', (look) => {
    const spelled = /#[0-9a-f]{3,8}\b|rgba?\(\s*\d|hsl|oklch|^\d+ \d+ \d+$/i
    const missed = SCOPES.flatMap((scope) =>
      Object.entries(before[look][scope])
        .filter(([token, value]) => spelled.test(value) && !NOT_A_THEMES.test(token))
        .filter(([token]) => !(THEME_TOKENS[scope] as readonly string[]).includes(token))
        .map(([token]) => `${scope} ${token}`),
    )
    expect(missed).toEqual([])
  })
})
