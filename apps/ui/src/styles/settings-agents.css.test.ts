import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules themselves: in Settings › Agents an account
// row's name keeps its whole width before its status does; a long status gives way first.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

const rule = (selector: RegExp) => css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1]

describe('an account row in Settings › Agents', () => {
  it('lets the status take only the room the name leaves, kept to the right', () => {
    const state = rule(/\n\.yl-set__state:has\(>\s*\.yl-set__state-text\)/)
    expect(state).toMatch(/flex:\s*1 1 0(px)?;/)
    expect(state).toMatch(/min-width:\s*0/)
    expect(state).toMatch(/justify-content:\s*flex-end/)
  })

  it('cuts a long status with an ellipsis rather than pushing the row past the card', () => {
    const text = rule(/\n\.yl-set__state-text/)
    expect(text).toMatch(/overflow:\s*hidden/)
    expect(text).toMatch(/text-overflow:\s*ellipsis/)
    expect(text).toMatch(/white-space:\s*nowrap/)
    expect(text).toMatch(/min-width:\s*0/)
  })

  it('lets the name shrink only when it does not fit its row on its own', () => {
    const name = rule(/\n\.yl-set__name/)
    expect(name).toMatch(/min-width:\s*0/)
    expect(name).toMatch(/text-overflow:\s*ellipsis/)
    expect(name).not.toMatch(/flex(-shrink)?:/)
  })
})
