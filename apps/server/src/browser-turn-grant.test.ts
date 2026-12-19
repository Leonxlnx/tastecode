import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '@harness/contracts'
import { BrowserTurnGrants, browserAsk } from './browser-turn-grant.js'

let n = 0
const asks = (tool: string, args: Record<string, unknown> = {}, prefix = 'mcp__tastecode__') =>
  ({
    id: `a${++n}`,
    kind: 'permissions',
    reason: `${prefix}${tool}\nWhat the tool does.\n${JSON.stringify(args)}`,
    createdAt: 1,
  }) satisfies ApprovalRequest

/** The owner's case: open a page and click twice, in one turn. */
function openAndClick(grants: BrowserTurnGrants, turn = 't1') {
  const open = asks('browser_open', { url: 'https://example.com/a' })
  expect(grants.covers('c1', turn, open)).toBe(false)
  grants.answered('c1', open.id, true)
  grants.saw('c1', 'https://example.com/a')
  return open
}

describe('one Browser card per turn', () => {
  it('asks once to open a page and click twice', () => {
    const grants = new BrowserTurnGrants()
    openAndClick(grants)
    expect(grants.covers('c1', 't1', asks('browser_click', { selector: '#a' }))).toBe(true)
    expect(grants.covers('c1', 't1', asks('browser_click', { x: 1, y: 2 }))).toBe(true)
    expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(true)
    expect(grants.covers('c1', 't1', asks('browser_screenshot'))).toBe(true)
  })

  it('reads every form an engine names the tools in', () => {
    for (const prefix of ['mcp__tastecode__', 'tastecode.', 'tastecode_'])
      expect(browserAsk(asks('browser_click', {}, prefix))?.tool).toBe('browser_click')
    expect(browserAsk(asks('browser_click', {}, 'mcp__other__'))).toBeUndefined()
    expect(browserAsk({ ...asks('browser_click'), kind: 'command' })).toBeUndefined()
  })

  it('asks again on another site, whether the agent goes there or a click took the page there', () => {
    const grants = new BrowserTurnGrants()
    openAndClick(grants)
    expect(grants.covers('c1', 't1', asks('browser_navigate', { url: 'https://other.com/' }))).toBe(
      false,
    )
    // Another scheme, port or subdomain is another site.
    for (const url of [
      'http://example.com/',
      'https://example.com:8443/',
      'https://a.example.com/',
    ])
      expect(grants.covers('c1', 't1', asks('browser_open', { url }))).toBe(false)
    grants.saw('c1', 'https://other.com/landing')
    expect(grants.covers('c1', 't1', asks('browser_click', { selector: '#b' }))).toBe(false)
  })

  it('ends with the turn', () => {
    const grants = new BrowserTurnGrants()
    openAndClick(grants)
    expect(grants.covers('c1', 't2', asks('browser_click'))).toBe(false)
    grants.ended('c1')
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
  })

  it('always asks before typing, and for every other tool', () => {
    const grants = new BrowserTurnGrants()
    openAndClick(grants)
    expect(grants.covers('c1', 't1', asks('browser_type', { selector: '#q', text: 'x' }))).toBe(
      false,
    )
    expect(grants.covers('c1', 't1', asks('computer_click', { x: 1, y: 1 }))).toBe(false)
    expect(
      grants.covers('c1', 't1', { id: 'b', kind: 'command', command: 'rm -rf x', createdAt: 1 }),
    ).toBe(false)
  })

  it('opens nothing on a no, and a no closes the turn grant', () => {
    const grants = new BrowserTurnGrants()
    const open = asks('browser_open', { url: 'https://example.com/' })
    grants.covers('c1', 't1', open)
    grants.answered('c1', open.id, false)
    grants.saw('c1', 'https://example.com/')
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
    openAndClick(grants)
    const away = asks('browser_click')
    grants.saw('c1', 'https://other.com/')
    grants.covers('c1', 't1', away)
    grants.answered('c1', away.id, false)
    grants.saw('c1', 'https://example.com/')
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
  })

  it('keeps chats apart and needs a page it knows', () => {
    const grants = new BrowserTurnGrants()
    openAndClick(grants)
    expect(grants.covers('c2', 't1', asks('browser_click'))).toBe(false)
    // A click with no page known yet (no Browser answer so far) asks.
    const fresh = new BrowserTurnGrants()
    expect(fresh.covers('c1', 't1', asks('browser_click'))).toBe(false)
    expect(fresh.covers('c1', 't1', asks('browser_open', { url: 'file:///C:/x.html' }))).toBe(false)
  })
})
