import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The page around the first run's sheet clips (`.nd-main` is overflow: hidden and `.nd-body` has no
// overflow of its own), and jsdom lays nothing out, so this reads the rule itself: while the sheet
// is up, New chat's page scrolls when the sheet and the chat box are taller than the window.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'agentset.css'),
  'utf8',
)

it('gives the spinner of a button at work room of its own before the words', () => {
  const rule = css.match(/\.yl-set__btn:has\(> \.yl-run\)\s*\{([^}]*)\}/)
  expect(rule?.[1]).toMatch(/display:\s*inline-flex/)
  expect(rule?.[1]).toMatch(/gap:\s*6px/)
})

describe('the first run sheet on a small window', () => {
  it('lets New chat scroll while it is up, so Done and the chat box can be reached', () => {
    const rule = css.match(/\.nd-body:has\(>\s*\.f-agentset-welcome\)\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/overflow-y:\s*auto/)
  })

  it('keeps Done above the chat box note that shares its line, so a click reaches it', () => {
    const rule = css.match(/\.f-agentset-welcome__foot\s*>\s*\.yl-set__btn\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/position:\s*relative/)
    expect(rule?.[1]).toMatch(/z-index:\s*1/)
  })
})
