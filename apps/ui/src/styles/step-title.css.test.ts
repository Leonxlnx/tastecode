import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules themselves. A step's title shrank by a
// fraction of a pixel beside a long command (flex-shrink 1 against the detail's 100), and
// text-overflow then cut "Run" to "R…". The layout was checked in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)
const rules = (selector: string) =>
  [
    ...css.matchAll(
      new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g'),
    ),
  ]
    .map((match) => match[1])
    .join('\n')

describe("a step's title beside a long detail", () => {
  it('does not shrink while the detail can still give way', () => {
    expect(rules('.yl-tl__title')).toMatch(/flex:\s*0 0 auto/)
  })

  it('still gives way when it alone is wider than the row', () => {
    const title = rules('.yl-tl__title')
    expect(title).toMatch(/max-width:\s*100%/)
    expect(title).toMatch(/text-overflow:\s*ellipsis/)
  })
})
