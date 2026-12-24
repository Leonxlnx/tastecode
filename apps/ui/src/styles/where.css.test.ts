import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const sheet = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)
const css = sheet.replace(/\/\*[^]*?\*\//g, '')

// A selector that ends in a :where() with a list in it stands under no class: the browser tries it
// on every element it styles. The hover rules stood so, and took a fifth of the time a long
// chat's rows took to style as it was scrolled.
it('has the hover rules looked up by class', () => {
  const hover = css.match(/:where\(\.nd\) :where\([^{}]*\{/g) ?? []
  expect(hover.length).toBeGreaterThan(10)
  expect(css).not.toMatch(
    /:where\([^()]*(\([^()]*\)[^()]*)*,[^()]*(\([^()]*\)[^()]*)*\)[^\s,{]*\s*[,{]/,
  )
})
