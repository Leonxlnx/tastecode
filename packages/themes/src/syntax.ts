/**
 * The app's own look as a theme: what a copy of it starts from, and how the interface lists it.
 * Choosing it puts no sheet on the page, so it is exactly what the stylesheets say.
 */
import { BUILT_IN_THEME_ID, type Theme, type ThemeLook, type ThemeSide } from '@harness/contracts'

export const SYNTAX_SEEDS = {
  dark: { base: '#131313', text: '#e6e6e7', accent: '#e6e6e7' },
  light: { base: '#ffffff', text: '#1f1f22', accent: '#1f1f22' },
} satisfies Record<ThemeLook, Pick<ThemeSide, 'base' | 'text' | 'accent'>>

/** The file a copy of it starts as. */
export const syntaxSource = (name: string) => ({
  name,
  look: 'both',
  dark: { ...SYNTAX_SEEDS.dark },
  light: { ...SYNTAX_SEEDS.light },
})

export const SYNTAX_THEME: Theme = {
  id: BUILT_IN_THEME_ID,
  name: 'Syntax',
  version: 'built-in',
  sides: {
    dark: { ...SYNTAX_SEEDS.dark, colours: {} },
    light: { ...SYNTAX_SEEDS.light, colours: {} },
  },
  fonts: {},
  programs: {},
  pictures: [],
  problems: [],
  source: `${JSON.stringify(syntaxSource('Syntax'), null, 2)}\n`,
}
