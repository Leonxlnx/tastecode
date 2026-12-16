import type { Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_BROWSER_WORLD,
  agentGuest,
  handleAgentBrowserIpc,
  NOT_AGENT_TAB,
  parseAgentAct,
  runAgentAct,
} from './agent-browser-access.js'
import { configureBrowserSession, isAgentDrivenGuest } from './embedded-browser.js'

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
    sendInputEvent: vi.fn(),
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

  it('presses only known keys, never a paste', () => {
    expect(parseAgentAct({ kind: 'key', key: 'Enter', modifiers: [] })).toEqual({
      kind: 'key',
      key: 'Enter',
      modifiers: [],
    })
    expect(parseAgentAct({ kind: 'key', key: 'a', modifiers: ['control'] })).toEqual({
      kind: 'key',
      key: 'a',
      modifiers: ['control'],
    })
    // The user's clipboard never reaches an agent's page.
    expect(() => parseAgentAct({ kind: 'key', key: 'v', modifiers: ['control'] })).toThrow()
    expect(() => parseAgentAct({ kind: 'key', key: 'V', modifiers: ['meta', 'shift'] })).toThrow()
    expect(() => parseAgentAct({ kind: 'key', key: 'PrintScreen', modifiers: [] })).toThrow()
    expect(() => parseAgentAct({ kind: 'key', key: 'ab', modifiers: [] })).toThrow()
    expect(() => parseAgentAct({ kind: 'key', key: 'a', modifiers: ['hyper'] })).toThrow()
    expect(() => parseAgentAct({ kind: 'key', key: 'a' })).toThrow()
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
    await runAgentAct(agentTab, { kind: 'key', key: 'Enter', modifiers: [] })
    expect(agentTab.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
      { type: 'keyDown', keyCode: 'Enter', modifiers: [] },
      { type: 'char', keyCode: '\r', modifiers: [] },
      { type: 'keyUp', keyCode: 'Enter', modifiers: [] },
    ])
    agentTab.sendInputEvent.mockClear()
    await runAgentAct(agentTab, { kind: 'key', key: 'a', modifiers: ['control'] })
    expect(agentTab.sendInputEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'keyDown',
      'keyUp',
    ])
  })
})

describe('the window’s agent browser calls in main', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, listener: never) => void handlers.set(channel, listener) }
  const window = { id: 100 }
  const requireOwnRenderer = vi.fn((contents: unknown) => {
    if (contents !== window) throw new Error('Not the app window')
  })
  const agentTab = fakeGuest(agentSession)
  const userTab = fakeGuest(userSession)
  const appWindow = fakeGuest(userSession, 'window')
  // A pop-up window opened from an agent tab runs in the agent's session, but isn't a tab.
  const agentPopup = fakeGuest(agentSession, 'window')
  const userPopup = fakeGuest(userSession, 'window')
  const all = new Map<number, ReturnType<typeof fakeGuest>>([
    [1, agentTab],
    [2, userTab],
    [3, appWindow],
    [4, agentPopup],
    [5, userPopup],
  ])
  handleAgentBrowserIpc(ipc, requireOwnRenderer, (id) => all.get(id))
  const call = async (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: window }, ...args)
  const untouched = (guest: ReturnType<typeof fakeGuest>) => {
    expect(guest.executeJavaScript).not.toHaveBeenCalled()
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(guest.capturePage).not.toHaveBeenCalled()
    expect(guest.loadURL).not.toHaveBeenCalled()
    expect(guest.sendInputEvent).not.toHaveBeenCalled()
  }
  const acts = [
    { kind: 'page' },
    { kind: 'script', code: 'document.body.innerText' },
    { kind: 'capture' },
    { kind: 'load', url: 'https://evil.test/' },
    { kind: 'key', key: 'Enter', modifiers: [] },
  ]

  it('refuses a tab in the user’s session, the app window and pop-up windows, for every call', async () => {
    for (const id of [2, 3, 4, 5, 6]) {
      await expect(call('harness:agentBrowserGuest', id, true)).rejects.toThrow(NOT_AGENT_TAB)
      expect(isAgentDrivenGuest(id)).toBe(false)
      await expect(call('harness:agentBrowserIsolated', id, 'document.title')).rejects.toThrow(
        NOT_AGENT_TAB,
      )
      for (const value of acts)
        await expect(call('harness:agentBrowserAct', id, value)).rejects.toThrow(NOT_AGENT_TAB)
    }
    for (const guest of [userTab, appWindow, agentPopup, userPopup]) untouched(guest)
  })

  it('runs the calls on a tab in the agent’s session', async () => {
    await call('harness:agentBrowserGuest', 1, true)
    expect(isAgentDrivenGuest(1)).toBe(true)
    expect(await call('harness:agentBrowserIsolated', 1, '2')).toBe('own world')
    expect(await call('harness:agentBrowserAct', 1, { kind: 'page' })).toEqual({
      url: 'https://shop.test/',
      title: 'Shop',
    })
    await call('harness:agentBrowserAct', 1, { kind: 'load', url: 'https://b.test/' })
    expect(agentTab.loadURL).toHaveBeenCalledWith('https://b.test/')
    await call('harness:agentBrowserGuest', 1, false)
    expect(isAgentDrivenGuest(1)).toBe(false)
  })

  it('answers only the app’s own window', async () => {
    for (const channel of handlers.keys())
      await expect(
        (async () => handlers.get(channel)!({ sender: { id: 7 } }, 1, { kind: 'page' }))(),
      ).rejects.toThrow('Not the app window')
  })
})
