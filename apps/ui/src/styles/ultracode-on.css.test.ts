import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rule itself; it was seen in a real browser.
const here = path.dirname(fileURLToPath(import.meta.url))
const desktop = readFileSync(path.join(here, 'desktop.css'), 'utf8')

describe('the Ultracode switch', () => {
  it('reads as on at a glance: a filled pill while pressed, not only brighter text', () => {
    const on = [...desktop.matchAll(/\n\.yl-chat__part--mode\[aria-pressed='true'\] \{([^}]*)\}/g)]
      .map((m) => m[1])
      .join('')
    expect(on).toMatch(/background:/)
  })
})
