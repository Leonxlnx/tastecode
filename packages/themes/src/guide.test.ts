import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkProgram, PROGRAM_HELPERS, PROGRAM_NAMES } from './glsl.js'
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

  it('names every colour and every value a program finds', () => {
    for (const name of COLOUR_NAMES) {
      const known =
        THEME_GUIDE.includes(`\`${name}\``) ||
        (name.startsWith('terminal-') &&
          THEME_GUIDE.includes(name.replace(/^terminal-(?:bright-)?/, '-')))
      expect(known, name).toBe(true)
    }
    for (const name of [...Object.keys(PROGRAM_NAMES), ...Object.keys(PROGRAM_HELPERS)])
      if (name !== 'time') expect(THEME_GUIDE, name).toMatch(new RegExp(`\`${name}[(\`]`))
  })

  it('has examples without a single problem', () => {
    const [smallest, , whole] = blocks('json')
    const [line, rain] = blocks('glsl')
    expect(readTheme({ id: 'a', file: 'a.json', source: smallest! }, 'v').problems).toEqual([])
    expect(checkProgram(line!)).toEqual([])
    const theme = readTheme(
      { id: 'b', file: 'theme.json', source: whole!, programs: { 'rain.glsl': rain! } },
      'v',
    )
    expect(theme.problems).toEqual([])
    expect(theme.sides.dark?.wallpaper).toMatchObject({ kind: 'program', program: 'rain.glsl' })
  })
})
