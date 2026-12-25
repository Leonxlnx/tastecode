import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// jsdom has no scroll timelines, so this reads the rules themselves. A box too short to scroll
// has no timeline, and an animation without one draws nothing: the fade stands as its rule says.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

it('keeps the fade at the top edge clear where nothing can scroll under it', () => {
  const rule = /@supports \(animation-timeline: scroll\(\)\) \{\s*\.yl-edge::after \{([^}]*)\}/
  expect(rule.exec(css)?.[1]).toMatch(/\n\s*opacity:\s*0;/)
  // And it still comes up once something has scrolled.
  expect(css).toMatch(/@keyframes yl-edge-fade \{\s*from \{[^}]*\}\s*to \{\s*opacity:\s*1;\s*\}/)
})
