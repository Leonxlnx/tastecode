import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules themselves: in a narrow chat column the
// head's title keeps about four letters and its folder and branch chips show a readable name
// or their icon alone (QA round 10, recheck 2). The layout is measured in a real browser.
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

describe("the chat's head in a narrow column", () => {
  it('keeps about four letters of the title', () => {
    expect(rules('.yl-thread__title')).toMatch(
      /min-width:\s*calc-size\(max-content, min\(size, 3\.8em\)\)/,
    )
  })

  it('lets the chips give way before the title, each down to its icon', () => {
    expect(rules('.yl-thread__where')).toMatch(/flex-shrink:\s*100000/)
    const chip = rules('.yl-thread__chip')
    expect(chip).toMatch(/flex-wrap:\s*wrap/)
    expect(chip).toMatch(/overflow:\s*hidden/)
    expect(chip).toMatch(/row-gap:\s*20px/)
    expect(rules('.yl-thread__chip > .yl-thread__name')).toMatch(/flex:\s*1 1 3\.8em/)
    // Both kinds of icon: the changes' stood 2px over the others once its words were gone.
    expect(rules('.yl-thread__chip > :is(.nd-icon, .nd-hicon)')).toMatch(/margin-block:\s*2px/)
  })

  // Beside a panel the head is 436px wide: the find bar kept its 288 and ran out of the chat, with
  // its Close half cut and Chat info out of reach.
  it('has the find bar give way once the title and the chips have', () => {
    const shrinks = (selector: string) =>
      Number(/flex-shrink:\s*(\d+)/.exec(rules(selector))?.[1] ?? NaN)
    expect(rules('.yl-find')).toMatch(/flex:\s*0 1 auto/)
    expect(rules('.yl-find__in')).toMatch(/\n\s*width:\s*100%/)
    expect(shrinks('.yl-thread__title')).toBeGreaterThanOrEqual(100)
    expect(shrinks('.yl-thread__where')).toBeGreaterThanOrEqual(
      100_000 * shrinks('.yl-thread__title'),
    )
  })

  // Two of its children have no width, and the head's gap beside each kept 20px from the names.
  it('gives the names the gaps beside what has no width', () => {
    const gap = /gap:\s*(\d+px)/.exec(rules('.yl-thread__head'))?.[1]
    expect(gap).toBeDefined()
    expect(rules('.yl-thread__head > :is(.yl-thread__gap, .yl-tfold:not([data-shown]))')).toContain(
      `margin-left: -${gap}`,
    )
  })
})

it("has a changed file's name stand under the words of its card's title", () => {
  const head = rules('.yl-files__head')
  const edge = Number(/padding:\s*0 (\d+)px/.exec(head)?.[1])
  const gap = Number(/gap:\s*(\d+)px/.exec(head)?.[1])
  // The title's icon is 14px wide (items.tsx).
  expect(rules('.yl-files__row')).toMatch(new RegExp(`padding:\\s*0 10px 0 ${edge + 14 + gap}px`))
})
