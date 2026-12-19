import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the layout was measured in a browser (the PR's
// pictures at 820, 860, 903 and 1,400 px with Files open).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)

const narrow = css.match(/@container yl-ask \(width < 360px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''

describe('a permission card in a narrow chat', () => {
  it('is measured by its own width', () => {
    expect(css).toMatch(/\.yl-tl\[data-card\] \{\s*container:\s*yl-ask \/ inline-size;/)
    expect(narrow).not.toBe('')
  })

  it('sets its buttons in two even columns instead of a ragged stack', () => {
    expect(narrow).toMatch(/\.yl-tl__ask \{[^}]*display:\s*grid;[^}]*grid-auto-flow:\s*row dense;/)
    expect(narrow).toMatch(/grid-template-columns:\s*1fr 1fr;/)
    expect(narrow).toMatch(/\.yl-tl__ask > \.yl-tl__q \{[^}]*grid-column:\s*1 \/ -1;/)
    expect(narrow).toMatch(
      /\.yl-tl__ask > \.yl-set__btn:nth-of-type\(2\):not\(:last-child\) \{[^}]*grid-column:\s*1 \/ -1;/,
    )
  })

  it('moves what the tool is on under its name rather than breaking it letter by letter', () => {
    expect(narrow).toMatch(/\.yl-tl__words \{[^}]*flex-wrap:\s*wrap;/)
  })
})
