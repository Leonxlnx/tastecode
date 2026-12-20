import { describe, expect, it } from 'vitest'
import type { DomainEvent } from '../core/dev'
import { ChatMirror } from './mirror'
import { turnScoped, turnSiteOf } from './words'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }

/** A Browser ask, as the server records it (with the turn's site when its yes extends). */
function card(id: string, tool: string, args: Record<string, unknown>, site?: string) {
  const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
  const events: DomainEvent[] = [
    {
      type: 'turn.started',
      turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1000 },
    },
    {
      type: 'approval.requested',
      request: {
        id,
        kind: 'permissions',
        reason: [`mcp__tastecode__${tool}`, JSON.stringify(args), site && `@turn-site ${site}`]
          .filter(Boolean)
          .join('\n'),
        createdAt: 1000,
      },
    },
  ]
  events.forEach((event, at) => chat.apply(event, at))
  const row = chat.history().items.find((item) => item.kind === 'tool')
  if (row?.kind !== 'tool') throw new Error('no card')
  return row
}

describe("the card's turn-wide yes", () => {
  it('reads the site the server put on the last line', () => {
    expect(turnSiteOf('mcp__tastecode__browser_click\n{}\n@turn-site https://example.com')).toBe(
      'https://example.com',
    )
    expect(turnSiteOf('mcp__tastecode__browser_click\n{}')).toBeUndefined()
  })

  // Review R1: only the server's own line on an ask about the app's Browser counts.
  it('ignores the mark on any other ask, and anywhere but the last line', () => {
    expect(turnSiteOf('mcp__other__fetch\nTitle\n{}\n@turn-site https://example.com')).toBe(
      undefined,
    )
    expect(turnSiteOf('Bash\n@turn-site https://example.com')).toBeUndefined()
    expect(
      turnSiteOf('mcp__tastecode__browser_type\n@turn-site https://example.com\n{"selector":"#q"}'),
    ).toBeUndefined()
  })

  it('says "Allow this turn" only where the server extends it, and names the site', () => {
    const click = card('a1', 'browser_click', { selector: '#go' }, 'https://example.com')
    expect(turnScoped.has(click.id)).toBe(true)
    expect(click.detail).toBe('#go · on example.com')
    // The open card names its site already.
    const open = card('a2', 'browser_open', { url: 'https://example.com/' }, 'https://example.com')
    expect(open.detail).toBe('example.com')
    expect(turnScoped.has(open.id)).toBe(true)
    // No site from the server (typing, an unknown page, no turn): a plain "Allow".
    const typing = card('a3', 'browser_type', { selector: '#q', text: 'x' })
    expect(turnScoped.has(typing.id)).toBe(false)
    expect(typing.detail).toBe('#q')
  })
})
