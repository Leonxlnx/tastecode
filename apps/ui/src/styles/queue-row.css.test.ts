import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the card was looked at in a browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
).replace(/\s+/g, ' ')

const rule = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0]

describe('a waiting message over the chat box', () => {
  it('has the whole row for its words until its controls show', () => {
    expect(
      rule(
        '.yl-queue__row:not(:is(:hover, :has(:focus-visible))) > :is(.yl-queue__one, .yl-queue__acts)',
      ),
    ).toContain('position: absolute')
    expect(rule('.yl-queue__row')).toContain('position: relative')
  })

  it('lets the controls go at once, not in a fade over the words that have the row back', () => {
    expect(
      rule(
        '.yl-queue__row:not(:is(:hover, :has(:focus-visible))) :is(.yl-queue__one, .yl-queue__acts .yl-act)',
      ),
    ).toContain('transition: none')
  })

  it('shows Send now with the others, under the pointer or the keys', () => {
    expect(rule('.yl-queue__row:is(:hover, :has(:focus-visible)) .yl-queue__one')).toContain(
      'opacity: 1',
    )
  })
})
