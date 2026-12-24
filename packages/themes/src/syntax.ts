/**
 * The app's own look as a theme: what a copy of it starts from, and how the interface lists it.
 * Choosing it puts no sheet on the page, so it is exactly what the stylesheets say.
 */
import { BUILT_IN_THEME_ID, type Theme, type ThemeLook, type ThemeSide } from '@harness/contracts'

export const SYNTAX_SEEDS = {
  dark: { base: '#131313', text: '#e6e6e7', accent: '#e6e6e7' },
  light: { base: '#ffffff', text: '#1f1f22', accent: '#1f1f22' },
} satisfies Record<ThemeLook, Pick<ThemeSide, 'base' | 'text' | 'accent'>>

/** The colours of its bands on New chat, which three greys cannot say (styles/features/home.css). */
export const SYNTAX_BANDS = {
  dark: {
    'band-1': '#ea4fae',
    'band-2': '#a650e4',
    'band-3': '#7460ee',
    'band-4': '#4f6cee',
    'band-5': '#3f86d8',
    'band-light': '#fff0fa',
  },
  light: {
    'band-1': '#fa3fa9',
    'band-2': '#a646ea',
    'band-3': '#6d57f0',
    'band-4': '#3f72f0',
    'band-5': '#1f8ae0',
    'band-light': '#4a1a4e',
  },
} satisfies Record<ThemeLook, Record<string, string>>

/**
 * The colours of its code, faint where a theme's own would be bright: those the app has
 * (styles/features/code.css), and where one of them could not be read on a changed line, the next
 * in the same hue that can (derive.ts), so a copy has nothing to correct.
 */
export const SYNTAX_CODE = {
  dark: {
    'code-keyword': '#bbb2e2',
    'code-string': '#d9c0ae',
    'code-number': '#dbb0c4',
    'code-type': '#e6e6e7',
    'code-function': '#e6e6e7',
    'code-property': '#e6e6e7',
    'code-escape': '#d9c0ae',
    'code-attribute': '#b8b8bb',
    'code-punctuation': '#9a9a9d',
  },
  light: {
    'code-keyword': '#554a7b',
    'code-string': '#654b3c',
    'code-number': '#714359',
    'code-type': '#1f1f22',
    'code-function': '#1f1f22',
    'code-property': '#1f1f22',
    'code-escape': '#654b3c',
    'code-attribute': '#505055',
    'code-punctuation': '#6b6b70',
  },
} satisfies Record<ThemeLook, Record<string, string>>

const colours = (look: ThemeLook) => ({ ...SYNTAX_BANDS[look], ...SYNTAX_CODE[look] })

/** The file a copy of it starts as. */
export const syntaxSource = (name: string) => ({
  name,
  look: 'both',
  dark: { ...SYNTAX_SEEDS.dark, colors: colours('dark') },
  light: { ...SYNTAX_SEEDS.light, colors: colours('light') },
})

export const SYNTAX_THEME: Theme = {
  id: BUILT_IN_THEME_ID,
  name: 'Syntax',
  version: 'built-in',
  sides: {
    dark: { ...SYNTAX_SEEDS.dark, colours: colours('dark') },
    light: { ...SYNTAX_SEEDS.light, colours: colours('light') },
  },
  fonts: {},
  programs: {},
  pictures: [],
  problems: [],
  source: `${JSON.stringify(syntaxSource('Syntax'), null, 2)}\n`,
}
