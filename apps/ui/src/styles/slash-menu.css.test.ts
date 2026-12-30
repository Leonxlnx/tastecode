import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the menu was looked at in a browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
).replace(/\s+/g, ' ')

const rule = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0]

it('ends a command name longer than the / menu in dots, not at its edge', () => {
  expect(rule('.yl-slash__name')).toContain('max-width: 100%')
  expect(rule('.yl-slash__name')).toContain('text-overflow: ellipsis')
})

it('wraps a path in what a command does, not cut at the end of the card', () => {
  expect(rule('.yl-slash__desc')).toContain('overflow-wrap: anywhere')
})
