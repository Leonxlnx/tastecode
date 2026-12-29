import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the rows were looked at in a browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
).replace(/\s+/g, ' ')

const under = (width: number) =>
  css.match(
    new RegExp(`@container prs \\(width < ${width}px\\) \\{((?: [^{}]+\\{[^{}]*\\})+) \\}`),
  )?.[1]

describe('a row in a narrow window', () => {
  it('gives up the repository, and on Waiting only the folder: the chat that asks stays named', () => {
    expect(under(560)).toContain('.yl-pr__repo { display: none; }')
    expect(under(560)).toContain('.yl-waiting__item .yl-pr__repo { display: block; }')
    expect(under(560)).toContain('.yl-waiting__item .yl-pr__repo > span { display: none; }')
  })

  it('leaves the line to what is asked where there is no room for both', () => {
    expect(under(400)).toContain('.yl-waiting__item .yl-pr__repo { display: none; }')
  })
})
