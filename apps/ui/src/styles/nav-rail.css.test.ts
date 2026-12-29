import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this does the rules' own sums: the marks at a chat's right edge
// (ChatRail.tsx) stay clear of the column's cards at every width.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? ''

describe("the mark of the message in view, at the chat's right edge", () => {
  const right = Number(rule('.yl-navrail').match(/right: (\d+)px/)?.[1])
  const [least, from, most] = (
    rule('.yl-navrail__mark[data-on]').match(
      /width: clamp\((\d+)px, \(100% - (\d+)px\) \* 1000, (\d+)px\)/,
    ) ?? []
  )
    .slice(1)
    .map(Number)
  const column = Number(rule('.yl-thread__col').match(/width: min\((\d+)px, 100%\)/)?.[1])
  const side = Number(rule('.yl-thread__scroll').match(/padding: 0 (\d+)px/)?.[1])

  /** Between the column's right edge and the mark's left end. */
  const gap = (chat: number) => {
    const mark = Math.min(Math.max(least!, (chat - right - from!) * 1000), most!)
    return Math.max(side, (chat - column) / 2) - right - mark
  }

  it('stands at least 6px off the cards, however narrow the chat is', () => {
    expect(rule('.yl-navrail')).toMatch(/left: 0/)
    for (let chat = 300; chat <= 1400; chat++) expect(gap(chat)).toBeGreaterThanOrEqual(6)
  })

  it('has its full length where there is room for it', () => {
    expect(most).toBe(16)
    expect(gap(900)).toBe(90 - 14 - 16)
  })
})
