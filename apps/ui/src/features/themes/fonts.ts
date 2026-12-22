import type { Theme, ThemeProblem } from '@harness/contracts'

const SAMPLE = 'mmmmmmmmmmlliWQ@0Oo&fjg'
const known = new Map<string, boolean>()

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
