import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rule itself; what is cut was found in a real browser.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

// 14px letters on a 16px line, hidden where they are too long: at 150 % the tails of g, p and y went too.
it('leaves the names and labels of rows room for the tails of their letters', () => {
  const rule = css.match(/([^{}]*)\{\s*margin-block: -2px;\s*padding-block: 2px;\s*\}/)
  const labels = rule?.[1]?.replace(/\/\*[\s\S]*?\*\//g, '').split(',')
  expect(labels?.map((label) => label.trim())).toEqual([
    '.nd .nd-workspace__name',
    '.yl-crow__title',
    '.yl-cproj__name',
    '.yl-dd__label',
    '.yl-dd__who > *',
    '.yl-dd__me .yl-dd__name',
    '.yl-pal__label',
  ])
})
