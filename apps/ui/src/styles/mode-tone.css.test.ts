import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out and resolves no custom properties, so this reads the rule itself.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

describe('the Full access mode', () => {
  it("shows its icon in the error tone on the chip and in the menu, and nothing else's", () => {
    const rule = css.match(
      /\n\.yl-chat__btn--mode\[data-mode='full'\] \.yl-chat__chip-icon,\n\.yl-mode-icon\[data-mode='full'\] \{([^}]*)\}/,
    )?.[1]
    expect(rule).toMatch(/color:\s*var\(--yl-error\)/)
    expect(css).not.toMatch(/data-mode='(ask|auto|review|plan)'/)
  })
})
