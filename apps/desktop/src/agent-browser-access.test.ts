import type { Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_BROWSER_WORLD,
  agentGuest,
  NOT_AGENT_TAB,
  parseAgentAct,
  runAgentAct,
} from './agent-browser-access.js'
import { configureBrowserSession } from './embedded-browser.js'

function fakeSession() {
  return {
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    on: vi.fn(),
  } as unknown as Session
}

const userSession = fakeSession()
const agentSession = fakeSession()
configureBrowserSession(userSession, {}, 'user')
configureBrowserSession(agentSession, {}, 'agent')

function fakeGuest(session: Session, type = 'webview') {
  return {
    getType: () => type,
    session,
    isDestroyed: () => false,
    getURL: () => 'https://shop.test/',
    getTitle: () => 'Shop',
    executeJavaScript: vi.fn(async () => 'page world'),
    executeJavaScriptInIsolatedWorld: vi.fn(async () => 'own world'),
    capturePage: vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AAAA' })),
    loadURL: vi.fn(async () => undefined),
  }
}

describe('what an agent may reach in the in-app browser', () => {
  const agentTab = fakeGuest(agentSession)
  const userTab = fakeGuest(userSession)
  const appWindow = fakeGuest(agentSession, 'window')
  const strangeSession = fakeGuest(fakeSession())
  const all = new Map<number, ReturnType<typeof fakeGuest>>([
    [1, agentTab],
    [2, userTab],
    [3, appWindow],
    [4, strangeSession],
  ])
  const lookup = (id: number) => all.get(id)

  it('only a webview in the agent session', () => {
    expect(agentGuest(1, lookup)).toBe(agentTab)
    // A tab in the user's session (signed in) is refused.
    expect(() => agentGuest(2, lookup)).toThrow(NOT_AGENT_TAB)
    // Not a webview, a session that isn't one of the Browser's, nothing, not an id.
    expect(() => agentGuest(3, lookup)).toThrow(NOT_AGENT_TAB)
    expect(() => agentGuest(4, lookup)).toThrow(NOT_AGENT_TAB)
    expect(() => agentGuest(5, lookup)).toThrow(NOT_AGENT_TAB)
    expect(() => agentGuest('1', lookup)).toThrow(NOT_AGENT_TAB)
    expect(() => agentGuest(1.5, lookup)).toThrow(NOT_AGENT_TAB)
    const gone = { ...agentTab, isDestroyed: () => true }
    expect(() => agentGuest(1, () => gone)).toThrow(NOT_AGENT_TAB)
  })

  it('a session keeps the kind it was first configured with', () => {
    configureBrowserSession(userSession, {}, 'agent')
    expect(() => agentGuest(2, lookup)).toThrow(NOT_AGENT_TAB)
  })

  it('accepts only the known acts, web addresses and bounded scripts', () => {
    expect(parseAgentAct({ kind: 'page' })).toEqual({ kind: 'page' })
    expect(parseAgentAct({ kind: 'capture' })).toEqual({ kind: 'capture' })
    expect(parseAgentAct({ kind: 'script', code: '1' })).toEqual({ kind: 'script', code: '1' })
    expect(parseAgentAct({ kind: 'load', url: 'https://a.test/' })).toEqual({
      kind: 'load',
      url: 'https://a.test/',
    })
    expect(() => parseAgentAct({ kind: 'load', url: 'file:///C:/secret' })).toThrow()
    expect(() => parseAgentAct({ kind: 'load', url: 'http://192.168.1.1/' })).toThrow()
    expect(() => parseAgentAct({ kind: 'script', code: 'x'.repeat(40_001) })).toThrow()
    expect(() => parseAgentAct({ kind: 'script' })).toThrow()
    expect(() => parseAgentAct({ kind: 'cookies' })).toThrow()
    expect(() => parseAgentAct(null)).toThrow()
  })

  it('runs each act on the checked page', async () => {
    expect(await runAgentAct(agentTab, { kind: 'page' })).toEqual({
      url: 'https://shop.test/',
      title: 'Shop',
    })
    expect(await runAgentAct(agentTab, { kind: 'script', code: '1' })).toBe('page world')
    expect(await runAgentAct(agentTab, { kind: 'isolated', code: '2' })).toBe('own world')
    expect(agentTab.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(AGENT_BROWSER_WORLD, [
      { code: '2' },
    ])
    expect(await runAgentAct(agentTab, { kind: 'capture' })).toBe('data:image/png;base64,AAAA')
    await runAgentAct(agentTab, { kind: 'load', url: 'https://b.test/' })
    expect(agentTab.loadURL).toHaveBeenCalledWith('https://b.test/')
  })
})
