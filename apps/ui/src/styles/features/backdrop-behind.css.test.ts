import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// happy-dom lays nothing out, so this reads the rules themselves.
const here = path.dirname(fileURLToPath(import.meta.url))
const css = readFileSync(path.join(here, 'backdrop.css'), 'utf8')
const chat = readFileSync(path.join(here, '../chat.css'), 'utf8')
const rule = (selector: string, within = css) =>
  within.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('the background behind a chat', () => {
  it('has no band of the plain page over it at the top edge, where the words fade by themselves', () => {
    expect(rule('\\.yl-backdrop-chat ~ \\.yl-thread \\.yl-edge::after')).toMatch(/display:\s*none/)
    expect(rule('\\n\\.yl-thread__scroll', chat)).toMatch(
      /mask-image:\s*linear-gradient\(\s*to bottom,\s*transparent 0,/,
    )
  })
})
