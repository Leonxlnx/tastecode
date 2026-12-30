import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// happy-dom lays nothing out, so this reads the rules; the menu was measured in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)
const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split('}')[0]

it('makes the profile menu as wide as an agent and its plan, both whole', () => {
  expect(rule('.yl-who')).toMatch(/width: max-content;\s*max-width: 288px;/)
  // A long name of your own and the rows' limits do not widen it.
  expect(rule('.yl-who :is(.yl-dd__me, .yl-acc__inner)')).toContain('contain: inline-size')
  // Each up to what it needs. A share of the row cut "SuperGrok Heavy" beside a short name.
  expect(rule('.yl-dd__who')).toContain('grid-auto-columns: minmax(0, max-content)')
  expect(css).not.toMatch(/\.yl-dd__plan[^{]*\{[^}]*max-width/)
})
