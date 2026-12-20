// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentAccount } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'

// The spinner paints in a worker, which the test page has none of.
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { standingText } = await import('../Settings')

// happy-dom lays nothing out, so the rule itself is read: the account row in Settings › Agents
// cut "At its limit, back 1:57 PM" to "At its limit, back 1:57 ..." (gate-a, run GU).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles', 'desktop.css'),
  'utf8',
)
const rule = (selector: string) => css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

const NOW = new Date(2026, 11, 19, 12, 0).getTime()
const account = (extra: Partial<AgentAccount>) =>
  ({ id: 'a', signedIn: true, ...extra }) as AgentAccount

describe('an account at its limit in Settings › Agents', () => {
  it('says when it is back, and asks to be shown whole', () => {
    const state = standingText(
      account({ standing: 'held', until: NOW + 117 * 60_000 } as Partial<AgentAccount>),
      NOW,
    )
    // Short, as the sidebar's limit card says it; in full on hover.
    expect(state.text).toMatch(/^Back \d{1,2}:\d{2}/)
    expect(state.title).toMatch(/^At its limit, back \d{1,2}:\d{2}/)
    expect(state.whole).toBe(true)
    expect(standingText(account({ standing: 'held' } as Partial<AgentAccount>), NOW).text).toBe(
      'At its limit',
    )
  })

  it('keeps the whole line and lets the name give way', () => {
    expect(rule('\\.yl-set__state\\[data-whole\\]')).toMatch(/flex:\s*none/)
    expect(rule('\\.yl-set__name')).toMatch(/text-overflow:\s*ellipsis/)
    // Placed after the rule that lets a long status give way, so it wins at equal weight.
    expect(css.indexOf('.yl-set__state[data-whole]')).toBeGreaterThan(
      css.indexOf('.yl-set__state:has(> .yl-set__state-text)'),
    )
  })

  it('still lets a long problem sentence give way', () => {
    expect(standingText(account({ signedIn: true, metered: true }), NOW).whole).toBeUndefined()
  })
})
