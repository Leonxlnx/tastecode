import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rule itself; the menu was measured in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

const rule = (selector: RegExp) => css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1]

describe("a two-line menu row's description", () => {
  it('wraps instead of being cut with an ellipsis', () => {
    const detail = rule(/\n\.yl-dd__item--two \.yl-dd__detail/)
    expect(detail).toMatch(/white-space:\s*normal/)
    expect(detail).toMatch(/overflow:\s*visible/)
    // It comes after the one-line default, so it wins at equal origin.
    expect(css.indexOf('\n.yl-dd__item--two .yl-dd__detail')).toBeGreaterThan(
      css.indexOf('\n.yl-dd__detail {'),
    )
  })
})
