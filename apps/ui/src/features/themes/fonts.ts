import type { Theme, ThemeProblem } from '@harness/contracts'

const SAMPLE = 'mmmmmmmmmmlliWQ@0Oo&fjg'
/** The fonts the app brings are there before a page has set a word in them. */
export const APP_FONTS = ['Geist Variable', 'Inter Variable', 'Geist Mono Variable'] as const
const known = new Map<string, boolean>(APP_FONTS.map((name) => [name, true]))

/**
 * Whether a font by that name is on this computer. A page may not ask directly; a text set in it
 * is as wide as in the font behind it exactly when it is not there.
 */
export function hasFont(name: string): boolean {
  const before = known.get(name)
  if (before !== undefined) return before
  const paint = document.createElement('canvas').getContext('2d')
  if (!paint) return true
  const wide = (font: string) => {
    paint.font = `72px ${font}`
    return paint.measureText(SAMPLE).width
  }
  const there = ['monospace', 'serif', 'sans-serif'].some(
    (behind) => wide(`"${name}", ${behind}`) !== wide(behind),
  )
  known.set(name, there)
  return there
}

/** The theme's fonts this computer does not have, said as its other problems are. */
export function missingFonts(theme: Theme): ThemeProblem[] {
  return (['interface', 'code'] as const).flatMap((kind) => {
    const name = theme.fonts[kind]
    if (!name || hasFont(name)) return []
    return [
      {
        file: 'theme.json',
        key: `fonts.${kind}`,
        reason: `"${name}" is not installed on this computer; the app’s own font is used.`,
        kind: 'error' as const,
      },
    ]
  })
}

type Font = { name: string; label: string }
const plain = (names: string): Font[] => names.split(', ').map((name) => ({ name, label: name }))
/** What an editor offers, as far as this computer has it: upright sans-serifs, and fonts for code. */
const OFFERED = {
  interface: [
    { name: 'Geist Variable', label: 'Geist' },
    { name: 'Inter Variable', label: 'Inter' },
    ...plain(
      'Aptos, Arial, Avenir Next, Bahnschrift, Calibri, Cantarell, DejaVu Sans, DM Sans, Fira Sans, Helvetica Neue, IBM Plex Sans, Lato, Manrope, Noto Sans, Open Sans, Poppins, Roboto, Segoe UI, Source Sans 3, Tahoma, Ubuntu, Verdana, Work Sans',
    ),
  ],
  code: [
    { name: 'Geist Mono Variable', label: 'Geist Mono' },
    ...plain(
      'Cascadia Code, Cascadia Mono, Consolas, DejaVu Sans Mono, Fira Code, Hack, IBM Plex Mono, Iosevka, JetBrains Mono, Lucida Console, Menlo, Monaco, Roboto Mono, SF Mono, Source Code Pro, Ubuntu Mono',
    ),
  ],
} satisfies Record<'interface' | 'code', Font[]>

export const fontsHere = (kind: keyof typeof OFFERED): Font[] =>
  OFFERED[kind].filter((font) => hasFont(font.name))
