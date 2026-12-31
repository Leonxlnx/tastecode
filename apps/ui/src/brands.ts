/**
 * The companies' own marks as the app shows them: assets/brands (where each comes from is in
 * its NOTES.md) and the agents' marks that live beside them in assets/providers.
 *
 * Three kinds of file, told apart by name:
 *   x.svg       in its colours, the same on both grounds;
 *   x.dark.svg  the one its maker draws for a dark ground, beside x.svg;
 *   x.ink.svg   a one-colour mark, in black, turned white on a dark ground (desktop.css).
 *
 * They are drawn as pictures, never as a mask: the page is a file, and Chromium takes no mask
 * from another file.
 */
import antigravity from './assets/providers/antigravity-mono.png'
import anthropic from './assets/providers/claude-mono.png'
import cursor from './assets/providers/cursor.png'
import grok from './assets/providers/grok.png'
import openai from './assets/providers/openai.png'
import opencode from './assets/providers/opencode.png'
import { companyOf } from './engine/lib/company-marks'

const FILES = import.meta.glob<string>('./assets/brands/*.svg', {
  eager: true,
  import: 'default',
  // Beside the program, not in it: a hundred of them would be read at every start.
  query: '?url&no-inline',
})

const marks = new Map<string, string>(
  Object.entries({ antigravity, anthropic, cursor, grok, openai, opencode }),
)
const tones = new Map<string, 'brand' | 'ink'>()
const onDark = new Map<string, string>()

for (const [file, src] of Object.entries(FILES)) {
  const [name = '', kind] = file.slice(file.lastIndexOf('/') + 1).split('.')
  if (kind === 'dark') continue
  marks.set(name, src)
  tones.set(src, kind === 'ink' ? 'ink' : 'brand')
  const dark = FILES[file.replace(/\.svg$/, '.dark.svg')]
  if (dark) onDark.set(src, dark)
}
// An agent that wears its maker's mark.
marks.set('gitlab-duo', marks.get('gitlab')!)

/** The picture of a mark; undefined where there is none, and the page says it in a letter. */
export const markOf = (key: string): string | undefined => marks.get(key)

/** How one of assets/brands is drawn (`data-tone`); undefined for every other picture. */
export const brandTone = (src: string): 'brand' | 'ink' | undefined => tones.get(src)

/** The picture for a dark ground, for a mark that has one of its own. */
export const brandOnDark = (src: string): string | undefined => onDark.get(src)

/** The first letter of a name, for one with no mark to be had: in the ink and the size of the
    one-colour marks beside it, without a tile. */
export function letterOf(name: string): string {
  const letter = /[\p{L}\p{N}]/u.exec(name)?.[0].toUpperCase() ?? '?'
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="12.6" text-anchor="middle" font-family="Segoe UI Variable Text,Segoe UI,-apple-system,system-ui,sans-serif" font-weight="600" font-size="13">${letter}</text></svg>`,
  )}`
}

/** The mark beside a connection: its company's, or its first letter. */
export const connectionMark = (connection: {
  name: string
  address?: string | undefined
}): string => {
  const company = companyOf(connection)
  return (company && markOf(company)) || letterOf(connection.name)
}
