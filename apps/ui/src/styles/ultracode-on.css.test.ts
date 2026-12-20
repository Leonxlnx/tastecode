import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so these read the rules themselves; both were seen in a real browser.
const here = path.dirname(fileURLToPath(import.meta.url))
const effort = readFileSync(path.join(here, 'effort.css'), 'utf8')

describe('the effort control', () => {
  it('names every level on one line under the slider', () => {
    const names = effort.match(/\n\.nd-effort__names \{([^}]*)\}/)?.[1]
    expect(names).toMatch(/flex-wrap:\s*nowrap/)
    expect(effort).toMatch(/\n\.nd-effort__name\[aria-pressed='true'\] \{/)
  })
})
