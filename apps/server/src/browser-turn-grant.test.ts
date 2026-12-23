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

/** The first card of the turn opens a page; the open's answer reports where it loaded. */
function opened(grants: BrowserTurnGrants, url = 'https://example.com/a', turn = 't1') {
  const open = asks('browser_open', { url })
  expect(grants.covers('c1', turn, open)).toBe(false)
  expect(grants.scope(open.id)).toEqual({ site: new URL(url).origin })
  grants.answered('c1', open.id, true)
  grants.saw('c1', 'open', url)
}

describe('one Browser card per turn', () => {
  it('covers the looking steps after the open card: read, screenshot, console, scroll, one click', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    for (const tool of ['browser_read_text', 'browser_screenshot', 'browser_console'])
      expect(grants.covers('c1', 't1', asks(tool))).toBe(true)
    expect(grants.covers('c1', 't1', asks('browser_scroll', { dx: 0, dy: 300 }))).toBe(true)
    grants.saw('c1', 'scroll', 'https://example.com/a')
    expect(grants.covers('c1', 't1', asks('browser_click', { selector: '#a' }))).toBe(true)
  })

  it('allows an ask once: one that comes back is put to the user', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    const look = asks('browser_screenshot')
    expect(grants.covers('c1', 't1', look)).toBe(true)
    expect(grants.covers('c1', 't1', look)).toBe(false)
    expect(grants.scope(look.id)).toEqual({ site: 'https://example.com' })
    expect(grants.covers('c1', 't1', asks('browser_screenshot'))).toBe(true)
  })

  it('reads every form an engine names the tools in', () => {
    for (const prefix of ['mcp__tastecode__', 'tastecode.', 'tastecode_'])
      expect(browserAsk(asks('browser_click', {}, prefix))?.tool).toBe('browser_click')
    expect(browserAsk(asks('browser_click', {}, 'mcp__other__'))).toBeUndefined()
    expect(browserAsk({ ...asks('browser_click'), kind: 'command' })).toBeUndefined()
  })

  // Review finding 1: an address carries text of the agent's choosing.
  it('always asks to open or navigate, also on the allowed site', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    for (const url of [
      'https://example.com/search?q=secret',
      'https://example.com/out?to=https://attacker.example/?d=secret',
    ]) {
      expect(grants.covers('c1', 't1', asks('browser_navigate', { url }))).toBe(false)
      expect(grants.covers('c1', 't1', asks('browser_open', { url }))).toBe(false)
    }
  })

  // Review finding 3, in the real order: the click's answer still reads the old address
  // (getURL before the new page commits); the new page shows up only later.
  // The desktop answers a click once a navigation it started has committed (settledPage), or
  // with no address when it did not in time.
  it("follows a click's settled address: the same site stays covered, another site asks", () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    grants.starting('c1', 'click')
    grants.saw('c1', 'click', 'https://example.com/b')
    expect(grants.covers('c1', 't1', asks('browser_click', { selector: '#c' }))).toBe(true)
    grants.starting('c1', 'click')
    grants.saw('c1', 'click', 'https://attacker.example/landing')
    const next = asks('browser_screenshot')
    expect(grants.covers('c1', 't1', next)).toBe(false)
    // A yes there would allow the other site, which the card then names.
    expect(grants.scope(next.id)).toEqual({ site: 'https://attacker.example' })
  })

  it('treats the site as unknown after a click answered without an address', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    grants.starting('c1', 'click')
    grants.saw('c1', 'click', undefined)
    const next = asks('browser_screenshot')
    expect(grants.covers('c1', 't1', next)).toBe(false)
    expect(grants.scope(next.id)).toBeUndefined()
  })

  // Review R2: an engine's parallel calls: an ask judged while a click still runs.
  it('asks for a step judged while a click, open or navigate is still running', () => {
    for (const action of ['click', 'open', 'navigate']) {
      const grants = new BrowserTurnGrants()
      opened(grants)
      grants.starting('c1', action)
      expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(false)
    }
    const grants = new BrowserTurnGrants()
    opened(grants)
    grants.starting('c1', 'read_text')
    expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(true)
  })

  it('makes the site unknown when a looking step reports another one, or fails', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    grants.saw('c1', 'read_text', 'https://other.example/')
    expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(false)
    opened(grants)
    grants.saw('c1', 'screenshot', undefined)
    expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(false)
  })

  it('ends with the turn', () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    expect(grants.covers('c1', 't2', asks('browser_click'))).toBe(false)
    grants.ended('c1')
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
  })

  it('always asks before typing and for every other tool; a yes to typing opens nothing', () => {
    const grants = new BrowserTurnGrants()
    const typing = asks('browser_type', { selector: '#q', text: 'x' })
    grants.saw('c1', 'open', 'https://example.com/')
    expect(grants.covers('c1', 't1', typing)).toBe(false)
    expect(grants.scope(typing.id)).toBeUndefined()
    grants.answered('c1', typing.id, true)
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
    expect(grants.covers('c1', 't1', asks('computer_click', { x: 1, y: 1 }))).toBe(false)
    expect(
      grants.covers('c1', 't1', { id: 'b', kind: 'command', command: 'rm -rf x', createdAt: 1 }),
    ).toBe(false)
  })

  // Review finding 2: a no to any Browser card closes the grant, typing and unknown sites too.
  it('closes the grant on a no to any Browser card', () => {
    for (const refused of [
      asks('browser_type', { selector: '#q', text: 'x' }),
      asks('browser_navigate', { url: 'https://example.com/b' }),
      asks('browser_open', { url: 'file:///C:/x.html' }),
    ]) {
      const grants = new BrowserTurnGrants()
      opened(grants)
      expect(grants.covers('c1', 't1', refused)).toBe(false)
      grants.answered('c1', refused.id, false)
      expect(grants.covers('c1', 't1', asks('browser_read_text'))).toBe(false)
    }
  })

  it('opens nothing without a turn, and grants a click card the site it names', () => {
    const grants = new BrowserTurnGrants()
    grants.saw('c1', 'open', 'https://example.com/')
    const noTurn = asks('browser_click')
    grants.covers('c1', undefined, noTurn)
    expect(grants.scope(noTurn.id)).toBeUndefined()
    const click = asks('browser_click', { selector: '#a' })
    expect(grants.covers('c1', 't1', click)).toBe(false)
    expect(grants.scope(click.id)).toEqual({ site: 'https://example.com' })
  })

  // Review finding 7: one Browser view can serve two chats.
  it("forgets another chat's page when this chat's Browser moves", () => {
    const grants = new BrowserTurnGrants()
    opened(grants)
    grants.saw('c2', 'open', 'https://other.example/')
    expect(grants.covers('c1', 't1', asks('browser_click'))).toBe(false)
  })
})
