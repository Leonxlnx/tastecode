import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// The test's page lays nothing out, so this reads the rules; the side was seen in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)
const rules = [...css.matchAll(/^([^\n{}]*code\[data-tight\]) \{\s*([^}]*?)\s*\}/gm)].map(
  ([, selector, body]) => [selector, body],
)

// Code reads from the left also among words from the right, so the end of its own line is no help:
// there it was pulled over the word before it, and the full stop after it stood a gap away.
it('pulls code towards the punctuation that follows it where the words read from the left', () => {
  expect(rules).toEqual([
    ['.yl-md :not(pre) > code[data-tight]', 'margin-right: -3px;'],
    // Closer, the stop stood on the ground of `config.ts`, before its name: `.config.ts`.
    [".yl-md [dir='rtl'] code[data-tight]", 'margin: 0;'],
    [".yl-md [dir='rtl'] [dir='ltr'] code[data-tight]", 'margin: 0 -3px 0 0;'],
  ])
})
