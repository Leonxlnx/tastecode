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
  })
})
