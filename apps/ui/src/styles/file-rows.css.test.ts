import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// The test's page lays nothing out, so this reads the rules; the rows were seen in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'panel.css'),
  'utf8',
)
const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split('}')[0] ?? ''
const px = (body: string, what: RegExp) => Number(what.exec(body)?.[1])

// The letter's middle was 9px from the row's end and the dot's 10.5px.
it('has the dot of a folder in line with the letters of its files', () => {
  const mark = rule('.yl-tree__mark')
  const dot = rule('.yl-tree__dot')
  const letter = px(mark, /padding-right: ([\d.]+)px/) + (px(mark, /width: ([\d.]+)px/) - 4) / 2
  const middle = px(dot, /margin: 0 ([\d.]+)px 0 auto/) + px(dot, /width: ([\d.]+)px/) / 2
  expect(middle).toBe(letter)
})

// Each centred by itself, a name in 13px letters stood a pixel under its folder and its counts.
it('has a found file, its folder and its counts on one line', () => {
  const line = rule(
    '.yl-filter__list .yl-tree__row > :is(.yl-tree__name, .yl-filter__dir, .yl-th__counts)',
  )
  expect(line).toMatch(/align-self: baseline/)
  // As tall as the row: they stay in its middle.
  expect(px(line, /line-height: (\d+)px/)).toBe(px(rule('.yl-row'), /height: (\d+)px/))
})
