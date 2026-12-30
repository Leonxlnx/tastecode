import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the layout was seen in the packaged copy at 903 px
// with the Browser open (the PR's pictures).
const read = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const css = read('chat.css')
const desktop = read('desktop.css')

describe('the working line scrolled past', () => {
  it('stays at the top of the column, over its fade and inside its height', () => {
    const line = /\.yl-thread__now \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(line).toMatch(/position:\s*sticky;/)
    const place = (name: string, rule: string) =>
      Number(new RegExp(`${name}:\\s*(\\d+)`).exec(rule)?.[1])
    const edge = /\n\.yl-edge \{([^}]*)\}/.exec(desktop)?.[1] ?? ''
    expect(place('z-index', line)).toBeGreaterThan(place('z-index', edge))
    // Its top and its 28 px: a message gone to lands under the fade, so under the line too.
    const chats = /\n\.yl-thread__scroll > \.yl-edge \{([^}]*)\}/.exec(css)?.[1] ?? edge
    expect(place('top', line) + 28).toBeLessThan(place('--yl-edge-h', chats))
  })

  it('has the page behind it only while it stands over something', () => {
    expect(css).toMatch(
      /@container yl-now scroll-state\(stuck: top\) \{\s*\.yl-thread__now > \.yl-now::before \{/,
    )
  })
})

describe('the working line in a low window', () => {
  it('scrolls with the rest, off the card that waits for an answer', () => {
    expect(css).toMatch(
      /@media \(height < 500px\) \{\s*\.yl-thread__now \{\s*position:\s*relative;\s*top:\s*auto;\s*\}/,
    )
    // After the line's own rule, which it would not win against otherwise.
    expect(css.indexOf('@media (height < 500px)')).toBeGreaterThan(
      css.indexOf('\n.yl-thread__now {'),
    )
  })
})

describe('the working line in a narrow chat', () => {
  it('drops the steps before it cuts what is happening', () => {
    expect(css).toMatch(/\.yl-thread__now \{[^}]*container:\s*yl-now \/ inline-size scroll-state;/)
    expect(css).toMatch(
      /@container yl-now \(width < 420px\) \{\s*\.yl-now__steps \{\s*display:\s*none;/,
    )
  })

  it('keeps the word for what happens beside a command past its time limit', () => {
    expect(css).toMatch(
      /@container yl-now \(width < 300px\) \{\s*\.yl-now__late > button \{\s*display:\s*none;/,
    )
    // After the rule of the note itself.
    expect(css.indexOf('@container yl-now (width < 300px)')).toBeGreaterThan(
      css.indexOf('\n.yl-now__late {'),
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
