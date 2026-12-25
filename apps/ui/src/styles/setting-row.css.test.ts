import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// happy-dom lays nothing out and runs no container queries, so this reads the rules themselves:
// Settings's rows put their choices on a line of their own, wrapping, where the row is
// too narrow for them beside the label (Colour stuck 68 px out of its card at a 1003 px window).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)
const rule = (selector: string, within = css) =>
  within.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('Settings rows on a narrow card', () => {
  const narrow = css
    .slice(css.indexOf('.yl-set__option {'))
    .match(/@container \(width < (\d+)px\)\s*\{([\s\S]*?)\n\}/)

  it('measure their own width and may wrap', () => {
    expect(rule('\\.yl-set__option')).toMatch(/container-type:\s*inline-size/)
    expect(rule('\\.yl-set__option')).toMatch(/flex-wrap:\s*wrap/)
  })

  it('give the choices a whole line, wrapping, below a width that fits Colour beside its label', () => {
    expect(Number(narrow?.[1])).toBeGreaterThanOrEqual(500)
    const body = narrow?.[2] ?? ''
    expect(rule('\\.yl-set__option > \\.yl-seg\\[data-many\\]', body)).toMatch(/flex:\s*1 0 100%/)
    expect(rule('\\.yl-set__option > \\.yl-seg\\[data-many\\]', body)).toMatch(/flex-wrap:\s*wrap/)
  })

  it('draw the chosen tab itself there, since the sliding pill only moves sideways', () => {
    const body = narrow?.[2] ?? ''
    expect(rule('\\.yl-set__option > \\.yl-seg\\[data-many\\] > \\.yl-seg__pill', body)).toMatch(
      /display:\s*none/,
    )
    expect(
      rule(
        "\\.yl-set__option > \\.yl-seg\\[data-many\\] > \\.yl-seg__tab\\[aria-checked='true'\\]",
        body,
      ),
    ).toMatch(/background:\s*var\(--yl-paper\)/)
  })
})
