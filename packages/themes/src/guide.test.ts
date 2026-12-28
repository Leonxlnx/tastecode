import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { THEME_GUIDE } from './guide.js'
import { COLOUR_NAMES } from './names.js'
import { readTheme } from './schema.js'

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/THEMES.md')
const blocks = (language: string) =>
  [...THEME_GUIDE.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].map(
    (match) => match[1]!,
  )

describe('docs/THEMES.md', () => {
  it('is what an agent is given (node packages/themes/guide.mjs after an edit)', () => {
    expect(THEME_GUIDE).toBe(readFileSync(PAGE, 'utf8').replaceAll('\r\n', '\n'))
  })

  it('is short enough to hand over', () => {
    expect(THEME_GUIDE.length).toBeLessThan(8_500)
  })

  it('names every colour, and no wallpaper to write: nothing draws one', () => {
    for (const name of COLOUR_NAMES) {
      const known =
        THEME_GUIDE.includes(`\`${name}\``) ||
        (name.startsWith('terminal-') &&
          THEME_GUIDE.includes(name.replace(/^terminal-(?:bright-)?/, '-')))
      expect(known, name).toBe(true)
    }
    expect(THEME_GUIDE).not.toMatch(/GLSL|## Wallpaper/)
  })

  it('has examples without a single problem', () => {
    const examples = blocks('json')
    expect(examples).toHaveLength(2)
    for (const source of examples)
      expect(readTheme({ id: 'a', file: 'a.json', source }, 'v').problems).toEqual([])
  })
})
