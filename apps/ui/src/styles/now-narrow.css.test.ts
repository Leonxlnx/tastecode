import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the layout was seen in the packaged copy at 903 px
// with the Browser open (the PR's pictures).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'chat.css'),
  'utf8',
)

describe('the working line in a narrow chat', () => {
  it('drops the "esc to stop" hint before it cuts what is happening', () => {
    expect(css).toMatch(/\.yl-thread__now \{[^}]*container:\s*yl-now \/ inline-size;/)
    expect(css).toMatch(
      /@container yl-now \(width < 340px\) \{\s*\.yl-now__stop \{\s*display:\s*none;/,
    )
  })

  it("drops a step's words whole, one line high, the seconds kept beside them", () => {
    const words = /\.yl-now__words \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(words).toMatch(/display:\s*flex;/)
    expect(words).toMatch(/flex-wrap:\s*wrap;/)
    expect(words).toMatch(/height:\s*18px;/)
    expect(words).toMatch(/overflow:\s*hidden;/)
    expect(css).toMatch(/\.yl-now__time \{\s*flex:\s*none;/)
    // The last word shown says that more followed.
    expect(css).toMatch(/\.yl-now__words > \[data-cut\]::after \{\s*content:\s*'…';/)
  })
})
