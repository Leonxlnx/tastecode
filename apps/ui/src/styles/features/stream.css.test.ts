import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// happy-dom lays nothing out, so this reads the rule itself. In a packaged build a table arriving
// row by row broke a short column's words ("change" / "d") when a longer row landed, and every row
// above grew a line taller in that frame.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'chat.css'),
  'utf8',
)

describe('a table, wherever Markdown is drawn', () => {
  it('keeps the words of its cells whole', () => {
    const rule = css.match(/\n\.yl-md :is\(th, td\)\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/overflow-wrap:\s*break-word/)
  })
})
