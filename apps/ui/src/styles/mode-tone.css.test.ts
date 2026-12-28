import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out and resolves no custom properties, so this reads the rule itself.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

describe('the modes', () => {
  it("all show their icons in the menu's own tone, Full access's key too", () => {
    expect(css).toMatch(/\n\.yl-mode-icon \{/)
    expect(css).not.toMatch(/data-mode='(ask|auto|review|full|plan)'/)
  })
})
