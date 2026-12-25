import { EventEmitter } from 'node:events'
import type { Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  ACT_CANCELLED,
  AGENT_BROWSER_WORLD,
  agentGuest,
  handleAgentBrowserIpc,
  loadAgentPage,
  NOT_AGENT_TAB,
  parseAgentAct,
  runAgentAct,
  settledPage,
} from './agent-browser-access.js'
import { agentActAnswer } from './agent-browser-answer.js'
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
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    on: vi.fn(),
    removeListener: vi.fn(),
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
  }
  const acts = [
    { kind: 'page' },
    { kind: 'script', code: 'document.body.innerText' },
    { kind: 'capture' },
    { kind: 'load', url: 'https://evil.test/' },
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

  it('answers a page that does not load with a warning, not a thrown main-process error', async () => {
    const refused = "ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:8765/index.html'"
    agentTab.loadURL.mockRejectedValueOnce(new Error(refused))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const answer = await call('harness:agentBrowserAct', 1, {
        kind: 'load',
        url: 'http://127.0.0.1:8765/index.html',
      })
      expect(answer).toEqual({ agentLoadFailed: refused })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(refused))
      expect(error).not.toHaveBeenCalled()
      // The window still hears it as the load's own rejection.
      expect(() => agentActAnswer(answer)).toThrow(refused)
      expect(agentActAnswer({ url: 'https://shop.test/', title: 'Shop' })).toEqual({
        url: 'https://shop.test/',
        title: 'Shop',
      })
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('answers only the app’s own window', async () => {
    for (const channel of handlers.keys())
      await expect(
        (async () => handlers.get(channel)!({ sender: { id: 7 } }, 1, { kind: 'page' }))(),
      ).rejects.toThrow('Not the app window')
  })
})

class EventGuest extends EventEmitter {
  url = 'http://127.0.0.1:3000/app'
  title = 'App'
  loading = false
  /** Only a frame inside the page still loads. */
  frameLoading = false
  destroyed = false
  constructor(readonly session: Session) {
    super()
  }
  getType = () => 'webview'
  isDestroyed = () => this.destroyed
  getURL = () => this.url
  getTitle = () => this.title
  isLoading = () => this.loading || this.frameLoading
  isLoadingMainFrame = () => this.loading
  executeJavaScript = vi.fn(async () => 'page world')
  executeJavaScriptInIsolatedWorld = vi.fn(async () => 'own world')
  capturePage = vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AAAA' }))
  loadURL = vi.fn(async (to: string) => {
    this.url = to
  })
}

describe('cancelling agent acts before they execute on a slow-loading page (S094)', () => {
  it('waits outside Electron while loading and never runs a cancelled click once loading ends', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, listener: never) => void handlers.set(channel, listener),
    }
    const window = { id: 200 }
    const requireOwnRenderer = vi.fn()
    const guest = new EventGuest(agentSession)
    guest.loading = true
    handleAgentBrowserIpc(ipc, requireOwnRenderer, (id) => (id === 1 ? guest : undefined))
    const call = (channel: string, ...args: unknown[]) =>
      handlers.get(channel)!({ sender: window }, ...args)

    const pendingClick = call(
      'harness:agentBrowserIsolated',
      1,
      'document.querySelector("#order").click()',
      'cmd-1',
    )
    // While the page is still loading, Electron's uncancelable executeJavaScriptInIsolatedWorld
    // has NOT been called yet.
    await Promise.resolve()
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()

    // Timeout or Stop cancels cmd-1 before the slow load ends.
    await call('harness:agentBrowserCancel', 'cmd-1')
    await expect(pendingClick).rejects.toThrow(ACT_CANCELLED)

    // When the slow load finishes later, the cancelled click never executes.
    guest.loading = false
    guest.emit('did-stop-loading')
    await Promise.resolve()
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()

    // A follow-up IPC for an already-cancelled commandId also aborts immediately.
    await expect(
      call('harness:agentBrowserAct', 1, { kind: 'script', code: '1+1', commandId: 'cmd-1' }),
    ).rejects.toThrow(ACT_CANCELLED)
    expect(guest.executeJavaScript).not.toHaveBeenCalled()

    // An uncancelled click runs once did-stop-loading fires.
    guest.loading = true
    const liveClick = call('harness:agentBrowserIsolated', 1, 'click()', 'cmd-2')
    await Promise.resolve()
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    guest.loading = false
    guest.emit('did-stop-loading')
    expect(await liveClick).toBe('own world')
    expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1)
  })

  it('does not hold a click back for a frame in the page that keeps loading', async () => {
    const guest = new EventGuest(agentSession)
    guest.frameLoading = true
    expect(await runAgentAct(guest, { kind: 'isolated', code: 'click()' })).toBe('own world')
    expect(await runAgentAct(guest, { kind: 'script', code: '1' })).toBe('page world')
  })

  it('clicks once the page is done, though a frame in it goes on loading', async () => {
    const guest = new EventGuest(agentSession)
    guest.loading = true
    guest.frameLoading = true
    const click = runAgentAct(guest, { kind: 'isolated', code: 'click()' })
    await Promise.resolve()
    expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    // No did-stop-loading: that waits for the frame.
    guest.loading = false
    expect(await click).toBe('own world')
    expect(guest.listenerCount('did-stop-loading')).toBe(0)
  }, 2_000)

  it('says where the page stands after a click while a frame in it keeps loading', async () => {
    const guest = new EventGuest(agentSession)
    guest.frameLoading = true
    expect(await settledPage(guest, 5, 5_000)).toEqual({ url: guest.url, title: guest.title })
  }, 2_000)

  it('aborts settledPage immediately when its command is cancelled', async () => {
    const guest = new EventGuest(agentSession)
    guest.loading = true
    const controller = new AbortController()
    const waiting = settledPage(guest, 400, 10_000, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toThrow(ACT_CANCELLED)
    expect(guest.listenerCount('did-navigate')).toBe(0)
    expect(guest.listenerCount('did-stop-loading')).toBe(0)
  })
})

describe('loading pages that redirect while loading (S097)', () => {
  it('follows a client-side redirect that aborts the initial loadURL with -3', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.url = to
      guest.emit('did-navigate', {}, to)
      // Page script redirects to /login while images are still loading.
      const login = 'http://127.0.0.1:3000/login'
      guest.emit('did-start-navigation', {}, login, false, true)
      guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', to, true)
      setTimeout(() => {
        guest.url = login
        guest.title = 'Sign in'
        guest.emit('did-navigate', {}, login)
        guest.loading = false
        guest.emit('did-stop-loading')
      }, 20)
      throw Object.assign(new Error(`ERR_ABORTED (-3) loading '${login}'`), {
        errno: -3,
        code: 'ERR_ABORTED',
      })
    })
    const result = await loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 50, 1_000)
    expect(result).toEqual({ url: 'http://127.0.0.1:3000/login', title: 'Sign in' })
    expect(guest.listenerCount('did-start-navigation')).toBe(0)
  })

  it('follows chained redirects until the final page commits and finishes', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.emit('did-navigate', {}, to)
      guest.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/login', false, true)
      setTimeout(() => {
        guest.url = 'http://127.0.0.1:3000/login'
        guest.emit('did-navigate', {}, guest.url)
        guest.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/oauth', false, true)
        guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', guest.url, true)
      }, 15)
      setTimeout(() => {
        guest.url = 'http://127.0.0.1:3000/oauth'
        guest.title = 'OAuth'
        guest.emit('did-navigate', {}, guest.url)
        guest.loading = false
        guest.emit('did-stop-loading')
      }, 35)
      throw new Error(`ERR_ABORTED (-3) loading '${to}'`)
    })
    expect(await loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 50, 1_000)).toEqual({
      url: 'http://127.0.0.1:3000/oauth',
      title: 'OAuth',
    })
  })

  it('waits for a replacement navigation that started right as loadURL resolved', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.url = to
      guest.title = 'App'
      guest.emit('did-navigate', {}, to)
      // Redirect starts just before loadURL resolves.
      guest.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/login', false, true)
      setTimeout(() => {
        guest.url = 'http://127.0.0.1:3000/login'
        guest.title = 'Login'
        guest.emit('did-navigate', {}, guest.url)
        guest.loading = false
        guest.emit('did-stop-loading')
      }, 20)
    })
    expect(await loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 50, 1_000)).toEqual({
      url: 'http://127.0.0.1:3000/login',
      title: 'Login',
    })
  })

  it('fails when the replacement navigation itself fails with a real network error', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/login', false, true)
      setTimeout(() => {
        guest.loading = false
        guest.emit(
          'did-fail-load',
          {},
          -102,
          'ERR_CONNECTION_REFUSED',
          'http://127.0.0.1:3000/login',
          true,
        )
        guest.emit('did-stop-loading')
      }, 15)
      throw new Error(`ERR_ABORTED (-3) loading '${to}'`)
    })
    await expect(
      loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 50, 1_000),
    ).rejects.toThrow("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:3000/login'")
  })

  it('still fails on -3 when no replacement navigation started (user Stop / cancellation)', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.loading = false
      guest.emit('did-stop-loading')
      throw new Error(`ERR_ABORTED (-3) loading '${to}'`)
    })
    await expect(
      loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 30, 1_000),
    ).rejects.toThrow("ERR_ABORTED (-3) loading 'http://127.0.0.1:3000/app'")
  })

  it('fails when the replacement navigation is aborted before committing or times out', async () => {
    const guest = new EventGuest(agentSession)
    guest.loadURL.mockImplementation(async (to: string) => {
      guest.loading = true
      guest.emit('did-start-navigation', {}, to, false, true)
      guest.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/login', false, true)
      setTimeout(() => {
        guest.loading = false
        guest.emit('did-stop-loading')
      }, 15)
      throw new Error(`ERR_ABORTED (-3) loading '${to}'`)
    })
    await expect(
      loadAgentPage(guest, 'http://127.0.0.1:3000/app', undefined, 30, 1_000),
    ).rejects.toThrow("ERR_ABORTED (-3) loading 'http://127.0.0.1:3000/app'")

    const slow = new EventGuest(agentSession)
    slow.loadURL.mockImplementation(async (to: string) => {
      slow.loading = true
      slow.emit('did-start-navigation', {}, to, false, true)
      slow.emit('did-start-navigation', {}, 'http://127.0.0.1:3000/hang', false, true)
      throw new Error(`ERR_ABORTED (-3) loading '${to}'`)
    })
    await expect(
      loadAgentPage(slow, 'http://127.0.0.1:3000/app', undefined, 30, 40),
    ).rejects.toThrow("ERR_ABORTED (-3) loading 'http://127.0.0.1:3000/app'")
  })
})
