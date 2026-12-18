// With six or more tabs the titles used to shrink to an icon and a letter and nothing folded:
// a tab now keeps room for the start of its title, and the ones that don't fit fold into "N more".
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TAB_MIN } from './tabs'

describe('the least room a tab keeps', () => {
  it('holds an icon and the start of a title, not a letter', () => {
    expect(TAB_MIN).toBeGreaterThanOrEqual(80)
  })

  it('is the same number in the stylesheet that shrinks the tabs', () => {
    const css = readFileSync(new URL('./styles/panel.css', import.meta.url), 'utf8')
    const rule = (selector: string) => {
      const start = css.indexOf('\n' + selector + ' {')
      return start < 0 ? '' : css.slice(start, css.indexOf('}', start))
    }
    expect(rule('.yl-ptab')).toContain(`min-width: ${TAB_MIN}px`)
    expect(rule('.yl-ptabs__list[data-folding] .yl-ptab:not([data-on])')).toContain(
      `max-width: ${TAB_MIN}px`,
    )
  })
})
