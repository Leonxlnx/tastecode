import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

// With 0.01ms on every element, whatever is inherited went down the tree one level a frame: the
// side panel's list came about 150 ms after the panel, only with reduced motion.
it('gives no element a transition of its own with reduced motion', () => {
  const css = readFileSync(resolve(import.meta.dirname, 'tokens.css'), 'utf8')
  const all = /@media \(prefers-reduced-motion: reduce\) \{\s*\*,[^}]*\}/.exec(css)?.[0]
  expect(all).toMatch(/transition-duration: 0s !important/)
})
