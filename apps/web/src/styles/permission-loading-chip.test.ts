import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const skeletonCss = readFileSync(new URL('./skeleton.css', import.meta.url), 'utf8')
const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')

describe('permission chip while the mode loads', () => {
  it('draws the dimmed mode icon, because the chip never shows its label', () => {
    // app.css hides the label at every width...
    expect(appCss).toMatch(
      /^\.composer__permission \.tool > span:not\(\.icon-morph\),\n\.composer__design > span \{\s*display: none;/m,
    )
    // ...so skeleton.css swaps the chip-coloured icon skeleton for the dimmed glyph.
    expect(skeletonCss).toMatch(
      /^\.tools \.composer-skeleton-permission__icon > \.skeleton \{\s*display: none;/m,
    )
    expect(skeletonCss).toMatch(
      /^\.composer-skeleton-permission__glyph \{\s*display: block;\s*opacity: 0\.55;/m,
    )
  })
})
