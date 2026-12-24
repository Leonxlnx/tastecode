import { describe, expect, it } from 'vitest'
import { styleFiles } from '../features/themes/css-tokens.test-support'

// A long chat's rows are styled as it is scrolled, so what a rule costs per element counts there.
// Measured in a headless browser with a chat of 420 turns: these three were about half of it.
const sheets = new Map(styleFiles().map(({ name, css }) => [name, css]))

describe('what a chat’s rows cost to style', () => {
  // A selector that ends in a :where() with a list in it stands under no class: it is tried on
  // every element.
  it('has the hover rules looked up by class', () => {
    const css = sheets.get('desktop.css')!
    expect(css.match(/:where\(\.nd\) :where\([^{}]*\{/g)?.length).toBeGreaterThan(10)
    expect(css).not.toMatch(
      /:where\([^()]*(\([^()]*\)[^()]*)*,[^()]*(\([^()]*\)[^()]*)*\)[^\s,{]*\s*[,{]/,
    )
  })

  // `:has(code)` has the browser look around every piece of code that comes in, wherever that is.
  it('has no :has() that asks for a tag every answer is made of', () => {
    const inside = /:has\(((?:[^()]|\([^()]*\))*)\)/g
    const tag = /(^|[\s>+~,(])(code|pre|p|span|a|li|ul|ol|strong|em|td|th|tr)\b/
    for (const [name, css] of sheets)
      expect(
        [...css.matchAll(inside)].map((one) => one[1]!).filter((asked) => tag.test(asked)),
        name,
      ).toEqual([])
  })

  // On the column it is worked out once, and what is inside takes it over. A theme's sheet has its
  // own on the root (packages/themes/src/css.test.ts).
  it('has the ink of a selection on the column, not on every element', () => {
    expect(sheets.get('chat.css')!.match(/\S*[ ]?::selection/g)).toEqual([
      '.yl-thread__col::selection',
    ])
  })
})
