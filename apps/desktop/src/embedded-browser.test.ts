import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import type { Event, WebContents, WebPreferences } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_BROWSER_PARTITION,
  AGENT_BROWSER_REQUEST,
  BROWSER_PARTITION,
  browserGuestUrl,
  browserSessionKind,
  configureBrowserSession,
  browserUserAgent,
  configureEmbeddedBrowser,
  leaveBrowserPage,
  guestPartition,
  isAgentSessionGuest,
  setAgentDrivenGuest,
} from './embedded-browser.js'
import { KEY_HELD_MS, MAX_OPEN_POPUPS, POPUP_GESTURE_MS } from './browser-popups.js'
import { projectPages } from './project-pages.js'

describe('embedded browser guest', () => {
  it('accepts HTTPS pages, loopback HTTP and a blank bootstrap document', () => {
    expect(browserGuestUrl('http://127.0.0.1:4311/preview')).toBe('http://127.0.0.1:4311/preview')
    expect(browserGuestUrl('http://127.38.0.1:5173/')).toBe('http://127.38.0.1:5173/')
    expect(browserGuestUrl('http://localhost:5173/')).toBe('http://localhost:5173/')
    expect(browserGuestUrl('http://app.localhost:5173/')).toBe('http://app.localhost:5173/')
    expect(browserGuestUrl('http://[::1]:5173/')).toBe('http://[::1]:5173/')
    expect(browserGuestUrl('https://example.com/')).toBe('https://example.com/')
    // The URL parser normalizes exotic spellings before the policy sees them.
    expect(browserGuestUrl('http://2130706433/')).toBe('http://2130706433/')
    expect(browserGuestUrl('http://0x7f.0.0.1/')).toBe('http://0x7f.0.0.1/')
    expect(() => browserGuestUrl('file:///etc/passwd')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('javascript:alert(1)')).toThrow('Invalid browser URL')
  })

  it('rejects plain HTTP off the host machine', () => {
    // Cloud metadata endpoints, LAN services and WAN sites share one answer.
    expect(() => browserGuestUrl('http://169.254.169.254/latest/meta-data')).toThrow(
      'Invalid browser URL',
    )
    expect(() => browserGuestUrl('http://169.254.169.254./')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://2852039166/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://192.168.1.1/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://10.0.0.1/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://100.64.0.1/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://example.com/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://[fe80::1]/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://[::ffff:a9fe:a9fe]/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://127.0.0.1.evil.example/')).toThrow('Invalid browser URL')
    expect(() => browserGuestUrl('http://localhost.evil.example/')).toThrow('Invalid browser URL')
  })

  it('strips Electron product markers without damaging the Chromium user agent', () => {
    expect(
      browserUserAgent(
        'Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36 Electron/43.4.0 TasteCode/1.0.0',
      ),
    ).toBe('Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36')
  })

  it('strips the name of today too, which Electron writes without spaces', () => {
    for (const name of [PRODUCT_NAME, PRODUCT_OS_NAME]) {
      const token = `${name.replace(/\s/g, '')}/0.6.0`
      expect(
        browserUserAgent(
          `Mozilla/5.0 AppleWebKit/537.36 ${token} Chrome/150.0.0.0 Electron/43.4.0 Safari/537.36`,
        ),
      ).toBe('Mozilla/5.0 AppleWebKit/537.36 Chrome/150.0.0.0 Safari/537.36')
    }
  })

  it('hardens guests before attachment and rejects privileged bootstrap URLs', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const willAttach = owner.listener('will-attach-webview')
    const event = { preventDefault: vi.fn() }
    const preferences = {
      allowRunningInsecureContent: true,
      backgroundThrottling: false,
      nodeIntegration: true,
      preload: '/tmp/untrusted.cjs',
      sandbox: false,
      webSecurity: false,
    }

    willAttach(event, preferences, { src: 'file:///private/data' })

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(preferences).toMatchObject({
      allowRunningInsecureContent: false,
      backgroundThrottling: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'persist:harness-browser',
      sandbox: true,
      webSecurity: true,
    })
    expect(preferences).not.toHaveProperty('preload')
  })

  it('lets no page keep the window behind its message boxes, and shows none of an agent’s', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const willAttach = owner.listener('will-attach-webview')
    const preferences = (partition: string): WebPreferences => {
      const made: WebPreferences = { partition }
      willAttach({ preventDefault: vi.fn() }, made, { src: 'https://a.test/' })
      return made
    }
    expect(preferences('persist:any')).toMatchObject({ safeDialogs: true, disableDialogs: false })
    expect(preferences(AGENT_BROWSER_REQUEST).disableDialogs).toBe(true)
  })

  it('denies permissions and keeps new-window links inside the guest', async () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents, { userSession: () => session as never })
    const session = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    const guest = {
      getUserAgent: vi.fn(() => 'Mozilla/5.0 Chrome/150 Safari/537.36 Electron/43.4.0'),
      loadURL: vi.fn(async () => undefined),
      on: vi.fn(),
      session,
      setUserAgent: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    }

    owner.listener('did-attach-webview')({}, guest)

    expect(session.setPermissionCheckHandler).toHaveBeenCalledOnce()
    expect(session.setPermissionRequestHandler).toHaveBeenCalledOnce()
    expect(guest.setUserAgent).toHaveBeenCalledWith('Mozilla/5.0 Chrome/150 Safari/537.36')

    // A tab an agent drives downloads nothing; the user's own tabs are unchanged.
    const willDownload = session.on.mock.calls.find(([name]) => name === 'will-download')![1] as (
      event: { preventDefault: () => void },
      item: unknown,
      contents: { id: number; hostWebContents: unknown },
    ) => void
    const download = (id: number) => {
      const event = { preventDefault: vi.fn() }
      // A tab's page: shown in its embedder, the window that hosts it.
      willDownload(event, file, { id, hostWebContents: { isDestroyed: () => true } })
      return event.preventDefault
    }
    setAgentDrivenGuest(7, true)
    expect(download(7)).toHaveBeenCalledOnce()
    expect(download(8)).not.toHaveBeenCalled()
    setAgentDrivenGuest(7, false)
    expect(download(7)).not.toHaveBeenCalled()

    const openWindow = guest.setWindowOpenHandler.mock.calls[0]![0]
    // A link to a new tab, clicked: it loads in the guest.
    const input = guest.on.mock.calls.find(([name]) => name === 'input-event')![1] as (
      event: unknown,
      input: { type: string },
    ) => void
    input({}, { type: 'mouseDown' })
    expect(openWindow({ url: 'https://example.com/next' })).toEqual({ action: 'deny' })
    await vi.waitFor(() => expect(guest.loadURL).toHaveBeenCalledWith('https://example.com/next'))
    expect(openWindow({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' })
    expect(guest.loadURL).toHaveBeenCalledOnce()
  })

  it('asks through the profile for what a page may use, never for a tab an agent drives', async () => {
    const owner = ownerHarness()
    const permissions = {
      check: vi.fn(() => true),
      request: vi.fn(async () => true),
    }
    const download = vi.fn()
    configureEmbeddedBrowser(owner.contents, {
      permissions,
      download,
      userSession: () => session as never,
    })
    const session = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    owner.listener('did-attach-webview')(
      {},
      {
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn(),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      },
    )

    const request = session.setPermissionRequestHandler.mock.calls[0]![0] as (
      contents: { id: number; getURL(): string },
      permission: string,
      callback: (allowed: boolean) => void,
      details: Record<string, unknown>,
    ) => void
    const asked = (id: number, details: Record<string, unknown>) =>
      new Promise<boolean>((resolve) =>
        request({ id, getURL: () => 'https://page.example/' }, 'media', resolve, details),
      )
    expect(
      await asked(31, {
        mediaTypes: ['video'],
        requestingUrl: 'https://meet.example/room',
        isMainFrame: true,
      }),
    ).toBe(true)
    expect(permissions.request).toHaveBeenCalledWith(
      'media',
      expect.objectContaining({ mediaTypes: ['video'] }),
      expect.objectContaining({
        url: 'https://meet.example/room',
        isMainFrame: true,
        agentDriven: false,
        from: expect.objectContaining({ id: 31 }),
      }),
    )
    setAgentDrivenGuest(32, true)
    await asked(32, { mediaTypes: ['audio'], isMainFrame: true })
    expect(permissions.request).toHaveBeenLastCalledWith(
      'media',
      expect.anything(),
      expect.objectContaining({
        url: 'https://page.example/',
        isMainFrame: true,
        agentDriven: true,
      }),
    )
    const check = session.setPermissionCheckHandler.mock.calls[0]![0] as (
      contents: { id: number } | null,
      permission: string,
      origin: string,
      details: { mediaType?: string },
    ) => boolean
    check({ id: 32 }, 'notifications', 'https://meet.example', {})
    expect(permissions.check).toHaveBeenLastCalledWith(
      'notifications',
      'https://meet.example',
      { mediaType: undefined },
      true,
    )
    setAgentDrivenGuest(32, false)

    // A user's download goes to the profile with the window that shows the tab.
    const willDownload = session.on.mock.calls.find(([name]) => name === 'will-download')![1] as (
      event: { preventDefault: () => void },
      item: unknown,
      contents: { id: number; hostWebContents: unknown },
    ) => void
    const item = { ...file, getFilename: () => 'a.zip' }
    const embedder = { id: 1, isDestroyed: () => false, send: vi.fn() }
    willDownload({ preventDefault: vi.fn() }, item, { id: 33, hostWebContents: embedder })
    expect(download).toHaveBeenCalledExactlyOnceWith(item, embedder)
    // The window hears that the address it asked for is a file, not a refused page.
    expect(embedder.send).toHaveBeenCalledExactlyOnceWith('harness:browserPageNotice', {
      guestId: 33,
      notice: 'download',
      url: 'https://files.test/get',
    })
  })

  it('asks the main process about page loads only, not about every request of a page', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const session = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    owner.listener('did-attach-webview')(
      {},
      {
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn(),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      },
    )
    expect(session.webRequest.onBeforeRequest).toHaveBeenCalledOnce()
    const [filter, listener] = session.webRequest.onBeforeRequest.mock.calls[0]!
    // A filter first: subresource requests (a page's fetches, pictures, scripts) never reach main.
    expect(filter).toEqual({ urls: ['<all_urls>'], types: ['mainFrame'] })
    expect(typeof listener).toBe('function')
  })

  it('lets an extension background page load, and nothing else off the web', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const session = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    owner.listener('did-attach-webview')(
      {},
      {
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn(),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      },
    )
    const beforeRequest = session.webRequest.onBeforeRequest.mock.calls[0]![1]
    const cancelled = (url: string, type: string) => {
      const callback = vi.fn()
      beforeRequest(
        { resourceType: 'mainFrame', url, webContents: { getType: () => type } },
        callback,
      )
      return callback.mock.calls[0]![0].cancel as boolean
    }
    expect(
      cancelled('chrome-extension://abc/_generated_background_page.html', 'backgroundPage'),
    ).toBe(false)
    expect(cancelled('chrome-extension://abc/options.html', 'webview')).toBe(true)
    expect(cancelled('file:///C:/x.html', 'backgroundPage')).toBe(true)
  })

  it('denies guest navigation to non-loopback HTTP at every hook', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)

    const event = { preventDefault: vi.fn() }
    owner.listener('will-attach-webview')(event, {}, { src: 'http://169.254.169.254/' })
    expect(event.preventDefault).toHaveBeenCalledOnce()

    const guestListeners = new Map<string, (...args: any[]) => void>()
    const guest = {
      getUserAgent: vi.fn(() => ''),
      loadURL: vi.fn(async () => undefined),
      on: vi.fn((name: string, listener: (...args: any[]) => void) =>
        guestListeners.set(name, listener),
      ),
      session: {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      },
      setUserAgent: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      stop: vi.fn(),
    }
    owner.listener('did-attach-webview')({}, guest)

    const willNavigate = guestListeners.get('will-navigate')
    willNavigate?.(event, 'http://169.254.169.254/latest/meta-data')
    willNavigate?.(event, 'https://example.com/')
    willNavigate?.(event, 'http://127.0.0.1:4311/preview')
    expect(event.preventDefault).toHaveBeenCalledTimes(2)

    const beforeRequest = guest.session.webRequest.onBeforeRequest.mock.calls[0]![1]
    for (const [url, cancel] of [
      ['http://example.invalid/', true],
      ['file:///private/data', true],
      ['https://example.com/', false],
      ['http://127.0.0.1:4311/preview', false],
      ['about:blank', false],
    ] as const) {
      const callback = vi.fn()
      beforeRequest({ resourceType: 'mainFrame', url }, callback)
      expect(callback).toHaveBeenCalledWith({ cancel })
    }
    const subresource = vi.fn()
    beforeRequest({ resourceType: 'image', url: 'https://example.com/image.png' }, subresource)
    expect(subresource).toHaveBeenCalledWith({ cancel: false })
    // Stopping a load there can crash Chromium: it is only heard, for the chat's own pages.
    expect(() =>
      guestListeners.get('did-start-navigation')?.({ url: 'http://example.invalid/' }),
    ).not.toThrow()
  })

  describe('an address the page may not go to', () => {
    /** A tab's page and the window that shows it. */
    const tab = () => {
      const owner = ownerHarness()
      configureEmbeddedBrowser(owner.contents)
      const listeners = new Map<string, (...args: any[]) => void>()
      const hostWebContents = { isDestroyed: () => false, send: vi.fn() }
      const guest = {
        id: 5,
        hostWebContents,
        getURL: () => 'https://docs.test/',
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session: {
          webRequest: { onBeforeRequest: vi.fn() },
          setPermissionCheckHandler: vi.fn(),
          setPermissionRequestHandler: vi.fn(),
          on: vi.fn(),
        },
      }
      owner.listener('did-attach-webview')({}, guest)
      const go = (event: string, url: string, isMainFrame = true) => {
        const preventDefault = vi.fn()
        listeners.get(event)!({ preventDefault, isMainFrame }, url)
        return preventDefault.mock.calls.length > 0
      }
      return {
        guest,
        go,
        click: () => listeners.get('input-event')!({}, { type: 'mouseDown' }),
        open: (url: string) => guest.setWindowOpenHandler.mock.calls[0]![0]({ url }),
        commit: (url: string) => listeners.get('did-navigate')!({}, url),
        told: () => hostWebContents.send.mock.calls.map(([, message]) => message.url),
        hostWebContents,
      }
    }

    it('is said to the window: a clicked link, a new window and a redirect', () => {
      const { go, click, open, told, hostWebContents } = tab()
      click()
      expect(go('will-navigate', 'http://old.test/a')).toBe(true)
      expect(open('http://old.test/b')).toEqual({ action: 'deny' })
      expect(go('will-redirect', 'http://old.test/c')).toBe(true)
      expect(hostWebContents.send).toHaveBeenNthCalledWith(1, 'harness:browserPageNotice', {
        guestId: 5,
        notice: 'refused',
        url: 'http://old.test/a',
      })
      expect(told()).toEqual(['http://old.test/a', 'http://old.test/b', 'http://old.test/c'])
    })

    it('is said once for a page that asks by itself, and again for the next page', () => {
      const { go, open, commit, told } = tab()
      expect(go('will-navigate', 'http://old.test/a')).toBe(true)
      expect(go('will-navigate', 'http://old.test/b')).toBe(true)
      expect(open('http://old.test/c')).toEqual({ action: 'deny' })
      expect(told()).toEqual(['http://old.test/a'])
      commit('https://docs.test/next')
      go('will-navigate', 'http://old.test/d')
      expect(told()).toEqual(['http://old.test/a', 'http://old.test/d'])
    })

    it('says nothing of a frame’s redirect, a script’s address or one the page may go to', () => {
      const { go, click, open, told } = tab()
      expect(go('will-redirect', 'http://ads.test/', false)).toBe(true)
      click()
      open('javascript:void(0)')
      open('about:blank')
      expect(go('will-navigate', 'https://docs.test/b')).toBe(false)
      expect(go('will-redirect', 'https://docs.test/c')).toBe(false)
      expect(told()).toEqual([])
    })
  })

  describe('what a page may do after a press on it', () => {
    const tab = (type = 'webview') => {
      const owner = ownerHarness()
      const session = {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      }
      configureEmbeddedBrowser(owner.contents, { userSession: () => session as never })
      const listeners = new Map<string, (...args: any[]) => void>()
      const guest = {
        id: 77,
        getType: () => type,
        getURL: () => 'https://docs.test/',
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: (name: string, listener: (...args: any[]) => void) => listeners.set(name, listener),
        setWindowOpenHandler: vi.fn(),
        session,
      }
      owner.listener('did-attach-webview')({}, guest)
      const may = (permission: string, isMainFrame = true) => {
        const callback = vi.fn()
        session.setPermissionRequestHandler.mock.calls[0]![0](guest, permission, callback, {
          isMainFrame,
        })
        return callback.mock.calls[0]![0] as boolean
      }
      return { may, click: () => listeners.get('before-mouse-event')!({}, { type: 'mouseDown' }) }
    }

    it('copies and fills the window from a button, never by itself', () => {
      vi.useFakeTimers({ now: 1_000 })
      try {
        const { may, click } = tab()
        expect(may('clipboard-sanitized-write')).toBe(false)
        expect(may('fullscreen')).toBe(false)
        click()
        expect(may('clipboard-sanitized-write')).toBe(true)
        expect(may('fullscreen')).toBe(true)
        // Reading the clipboard stays refused, and another site's frame writes nothing.
        expect(may('clipboard-read')).toBe(false)
        expect(may('clipboard-sanitized-write', false)).toBe(false)
        vi.advanceTimersByTime(60_000)
        expect(may('clipboard-sanitized-write')).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('fills no window in a pop-up, and does nothing in a tab an agent drives', () => {
      const popup = tab('window')
      popup.click()
      expect(popup.may('clipboard-sanitized-write')).toBe(true)
      expect(popup.may('fullscreen')).toBe(false)
      const { may, click } = tab()
      click()
      setAgentDrivenGuest(77, true)
      try {
        expect(may('clipboard-sanitized-write')).toBe(false)
        expect(may('fullscreen')).toBe(false)
      } finally {
        setAgentDrivenGuest(77, false)
      }
    })
  })

  describe('a page with unsaved changes', () => {
    /** A tab's page that asks before it is left, in the user's session or the agent's. */
    const tab = (agents = false) => {
      const owner = ownerHarness()
      const session = {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      }
      configureEmbeddedBrowser(owner.contents, {
        agentSession: () => (agents ? session : {}) as never,
        userSession: () => (agents ? {} : session) as never,
      })
      const listeners = new Map<string, (...args: any[]) => void>()
      const hostWebContents = { isDestroyed: () => false, send: vi.fn() }
      const guest = {
        id: 5,
        hostWebContents,
        getType: () => 'webview',
        isDestroyed: () => false,
        getURL: () => 'https://app.test/edit',
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        setWindowOpenHandler: vi.fn(),
        session,
      }
      owner.listener('did-attach-webview')({}, guest)
      return {
        guest,
        hostWebContents,
        say: (event: string, ...args: unknown[]) => listeners.get(event)!({}, ...args),
        /** Whether the page may go when it is asked to. */
        leaves: () => {
          const preventDefault = vi.fn()
          listeners.get('will-prevent-unload')!({ preventDefault })
          return preventDefault.mock.calls.length > 0
        },
        told: () => hostWebContents.send.mock.calls.map(([, message]) => message),
      }
    }

    it('stays up, and the window is told where it was going', () => {
      const { leaves, say, told } = tab()
      expect(leaves()).toBe(false)
      say('update-target-url', 'https://app.test/next')
      say('before-mouse-event', { type: 'mouseDown' })
      expect(leaves()).toBe(false)
      // A key may do anything: where to is not known.
      say('before-input-event', { type: 'keyDown', code: 'Enter' })
      expect(leaves()).toBe(false)
      expect(told()).toEqual([
        { guestId: 5, notice: 'unsaved', url: 'https://app.test/edit' },
        { guestId: 5, notice: 'unsaved', url: 'https://app.test/next' },
        { guestId: 5, notice: 'unsaved', url: '' },
      ])
    })

    it('goes once the window that shows it says so, and the next page asks again', () => {
      const { guest, hostWebContents, leaves, say } = tab()
      expect(leaveBrowserPage(guest as never, {})).toBe(false)
      expect(leaves()).toBe(false)
      expect(leaveBrowserPage(guest as never, hostWebContents)).toBe(true)
      expect(leaves()).toBe(true)
      say('did-navigate', 'https://app.test/next')
      expect(leaves()).toBe(false)
    })

    it('is left without a question in the agent’s session', () => {
      const { leaves, told } = tab(true)
      expect(leaves()).toBe(true)
      expect(told()).toEqual([])
    })
  })

  it('shows a chat page of the app scheme only in the user tab and refuses every file: request', () => {
    const owner = ownerHarness()
    const newSession = () => ({
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
      protocol: { handle: vi.fn() },
    })
    const agentSession = newSession()
    const userSession = newSession()
    configureEmbeddedBrowser(owner.contents, {
      agentSession: () => agentSession as never,
      userSession: () => userSession as never,
    })
    const grant = 'a'.repeat(32)
    const page = `syntax-page://${grant}/site/index.html`
    const other = `syntax-page://${'b'.repeat(32)}/index.html`

    const willAttach = owner.listener('will-attach-webview')
    const attachWith = (prefs: object, src: string) => {
      const event = { preventDefault: vi.fn() }
      willAttach(event, prefs as never, { src })
      return event.preventDefault.mock.calls.length === 0
    }
    expect(attachWith({}, page)).toBe(true)
    expect(attachWith({ partition: AGENT_BROWSER_REQUEST }, page)).toBe(false)
    expect(attachWith({}, 'file:///C:/work/site/index.html')).toBe(false)
    expect(attachWith({}, 'file://server/share/a.html')).toBe(false)

    const attach = (session: ReturnType<typeof newSession>, at: string) => {
      const listeners = new Map<string, (...args: any[]) => void>()
      const guest = {
        getType: () => 'webview',
        getURL: vi.fn(() => at),
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      }
      owner.listener('did-attach-webview')({}, guest)
      return { guest, listeners }
    }
    const navigate = (tab: ReturnType<typeof attach>, url: string) => {
      const event = { preventDefault: vi.fn() }
      tab.listeners.get('will-navigate')?.(event, url)
      return event.preventDefault.mock.calls.length === 0
    }
    const pageTab = attach(userSession, page)
    expect(navigate(pageTab, `syntax-page://${grant}/site/about.html`)).toBe(true)
    expect(navigate(pageTab, other)).toBe(false)
    expect(navigate(pageTab, 'file:///C:/Users/someone/')).toBe(false)
    expect(navigate(pageTab, 'file://attacker.example/share/x.png')).toBe(false)
    const webTab = attach(userSession, 'https://example.com/')
    expect(navigate(webTab, page)).toBe(false)
    const agentTab = attach(agentSession, page)
    expect(navigate(agentTab, `syntax-page://${grant}/site/about.html`)).toBe(false)

    pageTab.listeners.get('did-navigate')?.({}, page)
    expect(pageTab.guest.loadURL).not.toHaveBeenCalled()
    // The tab moving on to the web: the page answers nothing, until this tab goes back to it.
    const suspend = vi.spyOn(projectPages, 'suspend')
    const resume = vi.spyOn(projectPages, 'resume')
    const revoke = vi.spyOn(projectPages, 'revoke')
    pageTab.listeners.get('did-navigate')?.({}, 'https://example.com/')
    expect(suspend.mock.calls).toEqual([[grant]])
    const starts = (tab: ReturnType<typeof attach>, url: string, isMainFrame = true) =>
      tab.listeners.get('did-start-navigation')?.({ url, isMainFrame })
    starts(pageTab, page, false)
    starts(pageTab, other)
    starts(webTab, page)
    expect(resume).not.toHaveBeenCalled()
    starts(pageTab, page)
    expect(resume.mock.calls).toEqual([[grant]])
    // Back there it stays open; a way back that was stopped on the web closes it again.
    pageTab.listeners.get('did-stop-loading')?.()
    expect(suspend).toHaveBeenCalledTimes(1)
    pageTab.guest.getURL.mockReturnValue('https://example.com/')
    pageTab.listeners.get('did-stop-loading')?.()
    expect(suspend).toHaveBeenCalledTimes(2)
    expect(revoke).not.toHaveBeenCalled()
    pageTab.listeners.get('destroyed')?.()
    expect(revoke.mock.calls).toEqual([[grant]])
    for (const spy of [suspend, resume, revoke]) spy.mockRestore()
    agentTab.listeners.get('did-navigate')?.({}, page)
    expect(agentTab.guest.loadURL).toHaveBeenCalledWith('about:blank')

    const ask = (session: ReturnType<typeof newSession>, url: string) => {
      const callback = vi.fn()
      session.webRequest.onBeforeRequest.mock.calls[0]![1](
        { resourceType: 'mainFrame', url },
        callback,
      )
      return callback.mock.calls[0]![0]
    }
    expect(ask(userSession, page)).toEqual({ cancel: false })
    expect(ask(agentSession, page)).toEqual({ cancel: true })
    expect(ask(userSession, 'file:///C:/a.html')).toEqual({ cancel: true })

    // Both sessions answer every file: request (frames, pictures, scripts, any host) with a
    // refusal; only the user's serves the chat's pages.
    const schemes = (session: ReturnType<typeof newSession>) =>
      session.protocol.handle.mock.calls.map((call) => call[0])
    expect(schemes(userSession)).toEqual(['file', 'syntax-page'])
    expect(schemes(agentSession)).toEqual(['file'])
    const refuse = userSession.protocol.handle.mock.calls[0]![1] as () => Response
    expect(refuse().status).toBe(403)
  })

  it('gives the agent session only for the exact agent request, the user session otherwise', () => {
    expect(guestPartition(AGENT_BROWSER_REQUEST)).toBe(AGENT_BROWSER_PARTITION)
    for (const other of [
      undefined,
      '',
      'persist:yolren-browser',
      'Agent',
      'persist:agent',
      'harness-agent-browser',
    ])
      expect(guestPartition(other)).toBe(BROWSER_PARTITION)
    expect(AGENT_BROWSER_PARTITION.startsWith('persist:')).toBe(false)

    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const willAttach = owner.listener('will-attach-webview')
    const agentPreferences: WebPreferences = { partition: AGENT_BROWSER_REQUEST }
    willAttach({ preventDefault: vi.fn() }, agentPreferences, { src: 'https://a.test/' })
    expect(agentPreferences.partition).toBe(AGENT_BROWSER_PARTITION)
    // Read from the element's params when Electron leaves it out of the preferences.
    const fromParams: WebPreferences = {}
    willAttach({ preventDefault: vi.fn() }, fromParams, {
      src: 'https://a.test/',
      partition: AGENT_BROWSER_REQUEST,
    })
    expect(fromParams.partition).toBe(AGENT_BROWSER_PARTITION)
    // A page can't pick the agent's partition name itself, or any other.
    const named: WebPreferences = { partition: AGENT_BROWSER_PARTITION }
    willAttach({ preventDefault: vi.fn() }, named, { src: 'https://a.test/' })
    expect(named.partition).toBe(BROWSER_PARTITION)
    const user: WebPreferences = { partition: 'persist:yolren-browser' }
    willAttach({ preventDefault: vi.fn() }, user, { src: 'https://a.test/' })
    expect(user.partition).toBe(BROWSER_PARTITION)
  })

  it('runs agent tabs in a session with the same guard, no permissions and no downloads', () => {
    const owner = ownerHarness()
    const permissions = { check: vi.fn(() => true), request: vi.fn(async () => true) }
    const download = vi.fn()
    const newSession = () => ({
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    })
    const agentSession = newSession()
    const userSession = newSession()
    configureEmbeddedBrowser(owner.contents, {
      permissions,
      download,
      agentSession: () => agentSession as never,
      userSession: () => userSession as never,
    })
    const attach = (session: ReturnType<typeof newSession>) => {
      const guest = {
        getType: () => 'webview',
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn(),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      }
      owner.listener('did-attach-webview')({}, guest)
      return guest
    }
    const agentTab = attach(agentSession)
    const userTab = attach(userSession)
    expect(browserSessionKind(agentSession as never)).toBe('agent')
    expect(browserSessionKind(userSession as never)).toBe('user')
    expect(isAgentSessionGuest(agentTab as never)).toBe(true)
    expect(isAgentSessionGuest(userTab as never)).toBe(false)
    expect(isAgentSessionGuest({ getType: () => 'window', session: agentSession } as never)).toBe(
      false,
    )

    // The same request guard as the user's tabs.
    const beforeRequest = agentSession.webRequest.onBeforeRequest.mock.calls[0]![1]
    for (const [url, cancel] of [
      ['file:///C:/x.html', true],
      ['http://192.168.1.1/', true],
      ['chrome-extension://abc/options.html', true],
      ['https://a.test/', false],
      ['http://127.0.0.1:4690/', false],
    ] as const) {
      const callback = vi.fn()
      beforeRequest(
        { resourceType: 'mainFrame', url, webContents: { getType: () => 'webview' } },
        callback,
      )
      expect(callback).toHaveBeenCalledWith({ cancel })
    }
    // Every permission refused without asking the user.
    const check = agentSession.setPermissionCheckHandler.mock.calls[0]![0]
    expect(check({ id: 1 }, 'notifications', 'https://a.test', {})).toBe(false)
    const request = agentSession.setPermissionRequestHandler.mock.calls[0]![0]
    const answered = vi.fn()
    request({ id: 1, getURL: () => 'https://a.test/' }, 'media', answered, {
      mediaTypes: ['audio'],
    })
    expect(answered).toHaveBeenCalledWith(false)
    expect(permissions.check).not.toHaveBeenCalled()
    expect(permissions.request).not.toHaveBeenCalled()
    // Every download dropped, never handed to the profile.
    const willDownload = agentSession.on.mock.calls.find(([name]) => name === 'will-download')![1]
    const event = { preventDefault: vi.fn() }
    willDownload(event, {}, { id: 1 })
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(download).not.toHaveBeenCalled()
    // The same window-open and navigation rules; only its message boxes are told to the agent.
    expect(agentTab.setWindowOpenHandler).toHaveBeenCalledOnce()
    expect(agentTab.on.mock.calls.map(([name]) => name)).toEqual([
      ...userTab.on.mock.calls.map(([name]) => name),
      '-run-dialog',
    ])
  })

  it.each([
    { name: 'the agent session service is missing', agent: false },
    { name: 'the agent session object does not match', agent: true },
  ])('fails closed for a tab in a session it cannot name ($name)', ({ agent }) => {
    const owner = ownerHarness()
    const permissions = { check: vi.fn(() => true), request: vi.fn(async () => true) }
    const download = vi.fn()
    const newSession = () => ({
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    })
    const userSession = newSession()
    const otherAgentObject = newSession()
    const strange = newSession()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    configureEmbeddedBrowser(owner.contents, {
      permissions,
      download,
      userSession: () => userSession as never,
      ...(agent ? { agentSession: () => otherAgentObject as never } : {}),
    })
    const guest = {
      id: 9,
      getType: () => 'webview',
      getUserAgent: () => '',
      setUserAgent: vi.fn(),
      on: vi.fn(),
      loadURL: vi.fn(async () => undefined),
      setWindowOpenHandler: vi.fn(),
      session: strange,
    }
    owner.listener('did-attach-webview')({}, guest)

    // Not the user's: no permission prompt, no download handling. Not the agent's either.
    expect(browserSessionKind(strange as never)).toBe('unknown')
    expect(isAgentSessionGuest(guest as never)).toBe(false)
    const check = strange.setPermissionCheckHandler.mock.calls[0]![0]
    expect(check({ id: 9 }, 'notifications', 'https://a.test', {})).toBe(false)
    const answered = vi.fn()
    strange.setPermissionRequestHandler.mock.calls[0]![0](
      { id: 9, getURL: () => 'https://a.test/' },
      'media',
      answered,
      { mediaTypes: ['audio'] },
    )
    expect(answered).toHaveBeenCalledWith(false)
    expect(permissions.check).not.toHaveBeenCalled()
    expect(permissions.request).not.toHaveBeenCalled()
    const willDownload = strange.on.mock.calls.find(([name]) => name === 'will-download')![1]
    const event = { preventDefault: vi.fn() }
    willDownload(event, {}, { id: 9, hostWebContents: {} })
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(download).not.toHaveBeenCalled()
    // The same request guard as every Browser tab, and it says so in the log.
    expect(strange.webRequest.onBeforeRequest).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no permissions, no downloads'))
    warn.mockRestore()

    // The user's own session is still named and asks as before.
    owner.listener('did-attach-webview')({}, { ...guest, session: userSession })
    expect(browserSessionKind(userSession as never)).toBe('user')
  })

  it('keeps the kind a session was first configured with', () => {
    const session = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    configureBrowserSession(session as never, {}, 'agent')
    configureBrowserSession(session as never, {}, 'user')
    expect(browserSessionKind(session as never)).toBe('agent')
    expect(session.setPermissionCheckHandler).toHaveBeenCalledOnce()
  })

  it('opens a pop-up after a real input as a guarded window, anything else in the page', () => {
    const owner = ownerHarness()
    const popupOptions = { width: 500, height: 600, title: 'https://id.test' }
    const userSession = {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    }
    const made: { webContents: unknown; once: () => void }[] = []
    const popups = {
      options: vi.fn(() => popupOptions),
      create: vi.fn((_options: unknown, webContents: unknown) => {
        const window = { webContents, once: vi.fn(), isDestroyed: () => false, destroy: vi.fn() }
        made.push(window)
        return window
      }),
      problem: vi.fn(() => undefined),
      created: vi.fn(),
      embedder: vi.fn(),
    }
    configureEmbeddedBrowser(owner.contents, {
      popups: popups as never,
      userSession: () => userSession as never,
    })
    const contentsMock = () => {
      const listeners = new Map<string, (...args: any[]) => void>()
      return {
        listeners,
        mainFrame: { origin: 'https://opener.test' },
        getUserAgent: () => 'Chrome/150 Electron/43.4.0',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session: userSession,
      }
    }
    const guest = contentsMock()
    owner.listener('did-attach-webview')({}, guest)
    const open = guest.setWindowOpenHandler.mock.calls[0]![0]
    const input = (type: string) => guest.listeners.get('input-event')!({}, { type })
    const popup = (url = 'https://id.test/signin') =>
      open({
        url,
        disposition: 'new-window',
        features: 'width=500,height=600',
        referrer: { url: 'https://opener.test/page', policy: 'strict-origin-when-cross-origin' },
      })

    // No input: the page's own script opens nothing, not even in the page itself.
    expect(popup()).toEqual({ action: 'deny' })
    // A mouse move is no input.
    input('mouseMove')
    expect(popup()).toEqual({ action: 'deny' })
    expect(guest.loadURL).not.toHaveBeenCalled()
    expect(popups.options).not.toHaveBeenCalled()
    // A click: one pop-up window, not two.
    input('mouseDown')
    const allowed = popup()
    expect(allowed).toEqual({
      action: 'allow',
      outlivesOpener: false,
      overrideBrowserWindowOptions: popupOptions,
      createWindow: expect.any(Function),
    })
    expect(popups.options).toHaveBeenCalledWith(
      guest,
      'https://id.test/signin',
      'width=500,height=600',
    )
    expect(popup()).toEqual({ action: 'deny' })
    expect(guest.loadURL).not.toHaveBeenCalled()
    // Only http and https (loopback http): a non-web pop-up is refused outright, even after a click.
    input('mouseDown')
    const loads = guest.loadURL.mock.calls.length
    expect(popup('file:///C:/secret.txt')).toEqual({ action: 'deny' })
    expect(popup('javascript:alert(1)')).toEqual({ action: 'deny' })
    expect(popup('http://192.168.1.1/')).toEqual({ action: 'deny' })
    expect(guest.loadURL.mock.calls.length).toBe(loads)
    // A link to a new tab, clicked, keeps loading in the page.
    expect(open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })).toEqual({
      action: 'deny',
    })
    expect(guest.loadURL).toHaveBeenLastCalledWith('https://a.test/')
    expect(popups.options).toHaveBeenCalledOnce()

    // Electron hands over the page it made, with the page's features merged in: the window is
    // built from our options alone, gets the same guards, its own pop-up rule, and is handed over.
    const child = { ...contentsMock(), session: guest.session }
    const returned = allowed.createWindow({
      webContents: child,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      opacity: 0,
    })
    expect(popups.create).toHaveBeenCalledWith(popupOptions, child)
    const window = made[0]!
    expect(returned).toBe(child)
    expect(popups.problem).toHaveBeenCalledWith(window)
    expect(window.destroy).not.toHaveBeenCalled()
    expect(child.setUserAgent).toHaveBeenCalledWith('Chrome/150')
    expect(child.setWindowOpenHandler).toHaveBeenCalledOnce()
    for (const name of ['will-navigate', 'will-redirect', 'did-navigate', 'input-event'])
      expect(child.listeners.has(name)).toBe(true)
    const prevent = vi.fn()
    child.listeners.get('will-navigate')!({ preventDefault: prevent }, 'file:///C:/x')
    expect(prevent).toHaveBeenCalledOnce()
    expect(popups.created).toHaveBeenCalledWith(window, guest)
  })

  describe('pop-up rules a page cannot get around', () => {
    const newSession = () => ({
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
    })
    const contentsMock = (session: ReturnType<typeof newSession>, id = 1) => {
      const listeners = new Map<string, (...args: any[]) => void>()
      return {
        id,
        listeners,
        mainFrame: { origin: 'https://opener.test' },
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session,
      }
    }
    const setup = () => {
      const owner = ownerHarness()
      const userSession = newSession()
      const agentSession = newSession()
      const appWindow = { id: 100 }
      const windowMock = (webContents: unknown) => {
        const closed: (() => void)[] = []
        let destroyed = false
        return {
          webContents,
          once: vi.fn((name: string, listener: () => void) => {
            if (name === 'closed') closed.push(listener)
          }),
          isDestroyed: () => destroyed,
          destroy: vi.fn(() => {
            destroyed = true
          }),
          close: () => closed.forEach((listener) => listener()),
        }
      }
      const popups = {
        options: vi.fn(() => ({ width: 500, height: 600 })),
        create: vi.fn((_options: unknown, webContents: unknown) => windowMock(webContents)),
        problem: vi.fn((_window: unknown): string | undefined => undefined),
        created: vi.fn(),
        embedder: vi.fn((contents: { id: number }) => (contents.id >= 50 ? appWindow : undefined)),
      }
      const download = vi.fn()
      configureEmbeddedBrowser(owner.contents, {
        popups: popups as never,
        download,
        userSession: () => userSession as never,
        agentSession: () => agentSession as never,
      })
      const mount = (session = userSession) => {
        const guest = contentsMock(session)
        owner.listener('did-attach-webview')({}, guest)
        return guest
      }
      const guest = mount()
      const handler = (on = guest) => on.setWindowOpenHandler.mock.calls[0]![0]
      const popup = (fields: Record<string, unknown> = {}, on = guest) =>
        handler(on)({
          url: 'https://id.test/signin',
          disposition: 'new-window',
          features: '',
          referrer: { url: 'https://opener.test/page', policy: 'strict-origin-when-cross-origin' },
          ...fields,
        })
      const input = (fields: Record<string, unknown>, on = guest) =>
        on.listeners.get('input-event')!({}, fields)
      /** A click, a pop-up request, and the window Electron would ask for. */
      const createWindow = (session = userSession, id = 50) => {
        input({ type: 'mouseDown' })
        const allowed = popup()
        expect(allowed).toMatchObject({ action: 'allow' })
        allowed.createWindow({ webContents: contentsMock(session, id) })
        return popups.create.mock.results.at(-1)!.value as ReturnType<typeof windowMock>
      }
      return {
        guest,
        mount,
        popup,
        input,
        createWindow,
        popups,
        download,
        userSession,
        agentSession,
        appWindow,
      }
    }

    it('a click on one page never opens a pop-up for the page that loads next', () => {
      const { guest, popup, input } = setup()
      input({ type: 'mouseDown' })
      // The click followed a link; the next page calls window.open on its own.
      guest.listeners.get('did-navigate')!({}, 'https://next.test/')
      expect(popup()).toEqual({ action: 'deny' })
      // A click on the new page itself does open one.
      input({ type: 'mouseDown' })
      expect(popup()).toMatchObject({ action: 'allow' })
    })

    it('a key held down opens one pop-up, not one per repeat', () => {
      const { popup, input } = setup()
      input({ type: 'rawKeyDown', keyCode: 'Space' })
      expect(popup()).toMatchObject({ action: 'allow' })
      for (let n = 0; n < 5; n += 1) {
        input({ type: 'rawKeyDown', keyCode: 'Space', modifiers: ['isautorepeat'] })
        expect(popup()).toEqual({ action: 'deny' })
      }
    })

    it('keeps at most a few of a page’s pop-ups open at once', () => {
      const { popup, input, createWindow } = setup()
      const windows = []
      for (let n = 0; n < MAX_OPEN_POPUPS; n += 1) windows.push(createWindow(undefined, 50 + n))
      input({ type: 'mouseDown' })
      expect(popup()).toEqual({ action: 'deny' })
      // One closes: the next click may open one again.
      windows[0]!.close()
      input({ type: 'mouseDown' })
      expect(popup()).toMatchObject({ action: 'allow' })
    })

    it('opens no window when the pop-up’s site could not be shown in its title', () => {
      const { popup, input, popups, guest } = setup()
      popups.options.mockReturnValueOnce(undefined as never)
      input({ type: 'mouseDown' })
      expect(popup()).toEqual({ action: 'deny' })
      expect(guest.loadURL).toHaveBeenCalledWith('https://id.test/signin')
    })

    const nextTick = () => new Promise<void>((resolve) => process.nextTick(resolve))

    /** An empty pop-up as an https page asks for it: Chromium sends no referrer to about:blank. */
    const blank = {
      url: 'about:blank',
      referrer: { url: '', policy: 'strict-origin-when-cross-origin' },
    }

    it('opens a pop-up that starts empty, but never empties the page that asked for it', () => {
      const { guest, popup, input, popups, mount, agentSession } = setup()
      input({ type: 'mouseDown' })
      expect(popup(blank)).toMatchObject({ action: 'allow', outlivesOpener: false })
      // The click is used; then no click at all, a new tab, no window for it, an agent's page.
      expect(popup(blank)).toEqual({ action: 'deny' })
      input({ type: 'mouseDown' })
      expect(popup({ ...blank, disposition: 'foreground-tab' })).toEqual({ action: 'deny' })
      popups.options.mockReturnValueOnce(undefined as never)
      expect(popup(blank)).toEqual({ action: 'deny' })
      const agents = mount(agentSession)
      input({ type: 'mouseDown' }, agents)
      expect(popup(blank, agents)).toEqual({ action: 'deny' })
      expect(guest.loadURL).not.toHaveBeenCalled()
      expect(agents.loadURL).not.toHaveBeenCalled()
    })

    it('keeps an empty pop-up only when the page itself asked for it', async () => {
      const { popup, input, popups, userSession } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      /** The window Chromium makes for an allowed empty pop-up, opened by a frame of `origin`. */
      const make = async (allowed: ReturnType<typeof popup>, origin: string | undefined) => {
        expect(allowed).toMatchObject({ action: 'allow' })
        const child = { ...contentsMock(userSession, 50), mainFrame: { origin } }
        allowed.createWindow({ webContents: child })
        await nextTick()
        return popups.create.mock.results.at(-1)!.value as { destroy: ReturnType<typeof vi.fn> }
      }
      // Another site's frame, one without an origin, a window that names none.
      for (const origin of ['https://ads.test', 'https://x.opener.test', 'null', undefined]) {
        input({ type: 'mouseDown' })
        expect((await make(popup(blank), origin)).destroy).toHaveBeenCalledOnce()
        // The same press opens no second one for it, and still the page's own pop-up.
        expect(popup(blank)).toEqual({ action: 'deny' })
        expect(popup()).toMatchObject({ action: 'allow' })
        expect(popup()).toEqual({ action: 'deny' })
      }
      expect(popups.created).not.toHaveBeenCalled()
      warn.mockRestore()
      input({ type: 'mouseDown' })
      expect((await make(popup(blank), 'https://opener.test')).destroy).not.toHaveBeenCalled()
      expect(popups.created).toHaveBeenCalledOnce()
    })

    it('knows no page without an origin of its own as the one that asked', async () => {
      const { guest, popup, input, popups, userSession } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      guest.mainFrame.origin = 'null'
      input({ type: 'mouseDown' })
      const child = { ...contentsMock(userSession, 50), mainFrame: { origin: 'null' } }
      popup(blank).createWindow({ webContents: child })
      await nextTick()
      expect(popups.create.mock.results.at(-1)!.value.destroy).toHaveBeenCalledOnce()
      expect(popups.created).not.toHaveBeenCalled()
      warn.mockRestore()
    })

    it('closes a pop-up that is not in its opener’s session', async () => {
      const { createWindow, popups, agentSession } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      for (const session of [agentSession, newSession()]) {
        const window = createWindow(session)
        await nextTick()
        expect(window.destroy).toHaveBeenCalledOnce()
      }
      expect(popups.created).not.toHaveBeenCalled()
      warn.mockRestore()
      const same = createWindow()
      await nextTick()
      expect(same.destroy).not.toHaveBeenCalled()
      expect(popups.created).toHaveBeenCalledOnce()
    })

    it('closes a pop-up window that is not exactly as required, before it is ever shown', async () => {
      const { createWindow, popups, popup, input } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      for (const problem of ['no title bar', 'not opaque', 'always on top', 'not closable']) {
        popups.problem.mockReturnValueOnce(problem)
        const window = createWindow()
        await nextTick()
        expect(window.destroy).toHaveBeenCalledOnce()
        expect(warn).toHaveBeenLastCalledWith(`[browser] closed a pop-up window: ${problem}`)
      }
      // Never handed over (so never shown), and not counted as open.
      expect(popups.created).not.toHaveBeenCalled()
      for (let n = 0; n < MAX_OPEN_POPUPS; n += 1) createWindow()
      input({ type: 'mouseDown' })
      expect(popup()).toEqual({ action: 'deny' })
      warn.mockRestore()
    })

    it('builds the window from our options only, never from the page’s features', () => {
      const { popups, popup, input } = setup()
      const ours = { width: 500, height: 600, frame: true, opacity: 1 }
      popups.options.mockReturnValueOnce(ours as never)
      input({ type: 'mouseDown' })
      const allowed = popup({ features: 'popup,frame=no,opacity=0,alwaysOnTop=yes' })
      const webContents = { session: {} }
      allowed.createWindow({ webContents, frame: false, opacity: 0, alwaysOnTop: true })
      expect(popups.create).toHaveBeenCalledWith(ours, webContents)
    })

    it('makes nothing when Electron would make the window without a page in the opener’s session', () => {
      const { popups, popup, input } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      input({ type: 'mouseDown' })
      const allowed = popup()
      expect(allowed.createWindow({ width: 800, height: 600 })).toBeUndefined()
      expect(popups.create).not.toHaveBeenCalled()
      expect(popups.created).not.toHaveBeenCalled()
      warn.mockRestore()
    })

    it('closes any window Electron reports that the pop-up rules did not make', () => {
      const { guest } = setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const stray = { webContents: {}, destroy: vi.fn() }
      guest.listeners.get('did-create-window')!(stray, {})
      expect(stray.destroy).toHaveBeenCalledOnce()
      warn.mockRestore()
    })

    it('opens no window for noopener or noreferrer; the request loads in the tab instead', () => {
      const { guest, popup, input, popups } = setup()
      for (const features of ['popup,noopener', 'popup,noreferrer', 'width=500,NOOPENER=1']) {
        input({ type: 'mouseDown' })
        expect(popup({ features })).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenLastCalledWith('https://id.test/signin')
      }
      expect(popups.options).not.toHaveBeenCalled()
      // The click was not used up: the page's own pop-up still opens.
      expect(popup()).toMatchObject({ action: 'allow' })
    })

    it('a frame of another site on the page cannot use the user’s click on the page', () => {
      const { popup, input, popups } = setup()
      input({ type: 'mouseDown' })
      for (const referrer of [
        { url: 'https://ads.test/frame', policy: 'strict-origin-when-cross-origin' },
        { url: '', policy: 'no-referrer' },
        undefined,
      ])
        expect(popup({ referrer })).toEqual({ action: 'deny' })
      expect(popups.options).not.toHaveBeenCalled()
      // The main frame's own request, within the same gesture, opens one.
      expect(popup()).toMatchObject({ action: 'allow' })
    })

    it('a page in the agent’s session opens no pop-up window; it loads in its own tab', () => {
      const { mount, agentSession, popup, input, popups } = setup()
      const agentTab = mount(agentSession)
      input({ type: 'mouseDown' }, agentTab)
      expect(popup({}, agentTab)).toEqual({ action: 'deny' })
      expect(agentTab.loadURL).toHaveBeenCalledWith('https://id.test/signin')
      expect(popups.options).not.toHaveBeenCalled()
    })

    it('without an input a page opens nothing: no window, and nothing replaces the page', () => {
      const { guest, popup, popups } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      const post = { data: [], contentType: 'application/x-www-form-urlencoded' }
      // A pop-up, a plain window.open or a script's click on a target=_blank link, a link to a
      // background tab, a form posted to a new tab, a pop-up without its opener.
      expect(popup()).toEqual({ action: 'deny' })
      for (const disposition of ['foreground-tab', 'background-tab', 'new-window', 'other'])
        expect(open({ url: 'https://ad.test/', disposition, features: '' })).toEqual({
          action: 'deny',
        })
      expect(
        open({ url: 'https://ad.test/', disposition: 'foreground-tab', postBody: post }),
      ).toEqual({ action: 'deny' })
      expect(popup({ features: 'popup,noopener' })).toEqual({ action: 'deny' })
      expect(guest.loadURL).not.toHaveBeenCalled()
      expect(popups.options).not.toHaveBeenCalled()
    })

    it('right after an input a link to a new tab or a middle-click loads in the page', () => {
      const { guest, input } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      input({ type: 'mouseDown' })
      expect(open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })).toEqual(
        {
          action: 'deny',
        },
      )
      expect(guest.loadURL).toHaveBeenLastCalledWith('https://a.test/')
      // A page load does not use the input up, as it never did.
      expect(open({ url: 'https://b.test/', disposition: 'background-tab', features: '' })).toEqual(
        {
          action: 'deny',
        },
      )
      expect(guest.loadURL).toHaveBeenLastCalledWith('https://b.test/')
    })

    it('an input older than the pop-up time opens no window but loads in the page for five seconds', () => {
      const { guest, popup, input, popups } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      const link = () =>
        open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })
      const now = vi.spyOn(Date, 'now')
      try {
        now.mockReturnValue(10_000)
        input({ type: 'mouseDown' })
        // A handler that waited for a request: no window, the pop-up loads in the page as before.
        now.mockReturnValue(10_000 + POPUP_GESTURE_MS + 1)
        expect(popup()).toEqual({ action: 'deny' })
        expect(popups.options).not.toHaveBeenCalled()
        expect(guest.loadURL).toHaveBeenLastCalledWith('https://id.test/signin')
        // Four seconds after the press a link still loads in the page.
        now.mockReturnValue(14_000)
        expect(link()).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenLastCalledWith('https://a.test/')
        // Six seconds after it nothing opens.
        guest.loadURL.mockClear()
        now.mockReturnValue(16_000)
        expect(link()).toEqual({ action: 'deny' })
        expect(popup()).toEqual({ action: 'deny' })
        expect(guest.loadURL).not.toHaveBeenCalled()
        expect(popups.options).not.toHaveBeenCalled()
      } finally {
        now.mockRestore()
      }
    })

    it('a press inside a frame of another site loads the page’s pop-up in the page, never as a window', () => {
      const { guest, popup, popups } = setup()
      guest.listeners.get('before-mouse-event')!({}, { type: 'mouseDown', x: 10, y: 10 })
      expect(popup()).toEqual({ action: 'deny' })
      expect(popups.options).not.toHaveBeenCalled()
      expect(guest.loadURL).toHaveBeenLastCalledWith('https://id.test/signin')
    })

    it('the next Enter counts after a key-up was lost to a page that went away', () => {
      const { guest } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      const link = () =>
        open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })
      const key = (type: string) =>
        guest.listeners.get('before-input-event')!(
          {},
          { type, code: 'Enter', key: 'Enter', isAutoRepeat: false },
        )
      const now = vi.spyOn(Date, 'now')
      try {
        now.mockReturnValue(10_000)
        key('keyDown')
        expect(link()).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenCalledTimes(1)
        // The link loaded a new document; the key-up never came. The next Enter there counts.
        guest.listeners.get('did-navigate')!({}, 'https://a.test/')
        now.mockReturnValue(10_400)
        key('keyDown')
        expect(link()).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenCalledTimes(2)
        // Without a new document either: KEY_HELD_MS without a key-up ends the key.
        now.mockReturnValue(50_000)
        key('keyDown')
        now.mockReturnValue(50_000 + KEY_HELD_MS + 2_500)
        expect(link()).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenCalledTimes(2)
        key('keyDown')
        expect(link()).toEqual({ action: 'deny' })
        expect(guest.loadURL).toHaveBeenCalledTimes(3)
      } finally {
        now.mockRestore()
      }
    })

    it('the input a pop-up window used opens nothing else, in a window or in the page', () => {
      const { guest, popup, input } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      input({ type: 'mouseDown' })
      expect(popup()).toMatchObject({ action: 'allow' })
      expect(open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })).toEqual(
        {
          action: 'deny',
        },
      )
      expect(popup()).toEqual({ action: 'deny' })
      expect(guest.loadURL).not.toHaveBeenCalled()
    })

    it('a pop-up’s own page opens a pop-up after a click on it, and nothing without one', () => {
      const { createWindow, popups } = setup()
      createWindow()
      const child = popups.create.mock.calls.at(-1)![1] as ReturnType<typeof contentsMock>
      const openFromPopup = (fields: Record<string, unknown> = {}) =>
        child.setWindowOpenHandler.mock.calls[0]![0]({
          url: 'https://id.test/step2',
          disposition: 'new-window',
          features: '',
          referrer: { url: 'https://opener.test/page', policy: 'strict-origin-when-cross-origin' },
          ...fields,
        })
      expect(openFromPopup()).toEqual({ action: 'deny' })
      expect(openFromPopup({ disposition: 'foreground-tab' })).toEqual({ action: 'deny' })
      expect(child.loadURL).not.toHaveBeenCalled()
      child.listeners.get('input-event')!({}, { type: 'mouseDown' })
      expect(openFromPopup()).toMatchObject({ action: 'allow' })
    })

    it('a click or key press in a frame of another site lets a link load in the page, never a pop-up window', () => {
      const { guest, popup, popups } = setup()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      const frameLink = () =>
        open({
          url: 'https://video.test/watch',
          disposition: 'foreground-tab',
          features: '',
          referrer: { url: 'https://video.test/embed', policy: 'strict-origin-when-cross-origin' },
        })
      // Electron reports input routed into an out-of-process frame only as before-mouse-event.
      guest.listeners.get('before-mouse-event')!({}, { type: 'mouseDown', x: 10, y: 10 })
      expect(frameLink()).toEqual({ action: 'deny' })
      expect(guest.loadURL).toHaveBeenLastCalledWith('https://video.test/watch')
      // It is no click for a pop-up window of the page.
      expect(popup()).toEqual({ action: 'deny' })
      expect(popups.options).not.toHaveBeenCalled()
      // A key press there (before-input-event), after the page moved on.
      guest.listeners.get('did-navigate')!({}, 'https://opener.test/next')
      guest.loadURL.mockClear()
      expect(frameLink()).toEqual({ action: 'deny' })
      expect(guest.loadURL).not.toHaveBeenCalled()
      guest.listeners.get('before-input-event')!(
        {},
        { type: 'keyDown', code: 'Enter', key: 'Enter', isAutoRepeat: false },
      )
      expect(frameLink()).toEqual({ action: 'deny' })
      expect(guest.loadURL).toHaveBeenLastCalledWith('https://video.test/watch')
      // Mouse moves and key repeats are no input.
      guest.listeners.get('did-navigate')!({}, 'https://opener.test/again')
      guest.loadURL.mockClear()
      guest.listeners.get('before-mouse-event')!({}, { type: 'mouseMove', x: 1, y: 1 })
      guest.listeners.get('before-input-event')!(
        {},
        { type: 'keyDown', code: 'KeyA', key: 'a', isAutoRepeat: true },
      )
      expect(frameLink()).toEqual({ action: 'deny' })
      expect(guest.loadURL).not.toHaveBeenCalled()
    })

    it('opens nothing without an input in a session main cannot name, or without pop-up windows', () => {
      const owner = ownerHarness()
      configureEmbeddedBrowser(owner.contents)
      const listeners = new Map<string, (...args: any[]) => void>()
      const guest = {
        getUserAgent: () => '',
        setUserAgent: vi.fn(),
        on: vi.fn((name: string, listener: (...args: any[]) => void) =>
          listeners.set(name, listener),
        ),
        loadURL: vi.fn(async () => undefined),
        setWindowOpenHandler: vi.fn(),
        session: newSession(),
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      owner.listener('did-attach-webview')({}, guest)
      warn.mockRestore()
      const open = guest.setWindowOpenHandler.mock.calls[0]![0]
      for (const disposition of ['new-window', 'foreground-tab', 'background-tab'])
        expect(open({ url: 'https://ad.test/', disposition, features: '' })).toEqual({
          action: 'deny',
        })
      expect(guest.loadURL).not.toHaveBeenCalled()
    })

    it('a page in the agent’s session keeps loading what it opens in its own tab', () => {
      const { mount, agentSession, popup, popups } = setup()
      const agentTab = mount(agentSession)
      const open = agentTab.setWindowOpenHandler.mock.calls[0]![0]
      // The agent's clicks are script clicks: no input event ever comes.
      expect(popup({}, agentTab)).toEqual({ action: 'deny' })
      expect(agentTab.loadURL).toHaveBeenLastCalledWith('https://id.test/signin')
      expect(open({ url: 'https://a.test/', disposition: 'foreground-tab', features: '' })).toEqual(
        {
          action: 'deny',
        },
      )
      expect(agentTab.loadURL).toHaveBeenLastCalledWith('https://a.test/')
      expect(popups.options).not.toHaveBeenCalled()
    })

    it('lists a pop-up’s download in the app window, and never saves one unseen', () => {
      const { userSession, download, appWindow } = setup()
      const willDownload = userSession.on.mock.calls.find(([name]) => name === 'will-download')![1]
      const item = { ...file, getFilename: () => 'report.txt' }
      // From a pop-up (no host webContents): the app window the pop-up belongs to lists it.
      const fromPopup = { preventDefault: vi.fn() }
      willDownload(fromPopup, item, { id: 50 })
      expect(fromPopup.preventDefault).not.toHaveBeenCalled()
      expect(download).toHaveBeenCalledWith(item, appWindow)
      // From something no window shows: dropped.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const unseen = { preventDefault: vi.fn() }
      willDownload(unseen, item, { id: 7 })
      expect(unseen.preventDefault).toHaveBeenCalledOnce()
      expect(download).toHaveBeenCalledOnce()
      warn.mockRestore()
    })
  })

  it('without pop-up windows every pop-up loads in the page, as before', () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const listeners = new Map<string, (...args: any[]) => void>()
    const guest = {
      getUserAgent: () => '',
      setUserAgent: vi.fn(),
      on: vi.fn((name: string, listener: (...args: any[]) => void) =>
        listeners.set(name, listener),
      ),
      loadURL: vi.fn(async () => undefined),
      setWindowOpenHandler: vi.fn(),
      session: {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      },
    }
    owner.listener('did-attach-webview')({}, guest)
    listeners.get('input-event')!({}, { type: 'mouseDown' })
    const open = guest.setWindowOpenHandler.mock.calls[0]![0]
    expect(open({ url: 'https://id.test/', disposition: 'new-window', features: '' })).toEqual({
      action: 'deny',
    })
    expect(guest.loadURL).toHaveBeenCalledWith('https://id.test/')
  })

  it.each([
    { contentType: 'application/x-www-form-urlencoded', boundary: undefined },
    { contentType: 'multipart/form-data', boundary: '----chromium-form-boundary' },
  ])('preserves target=_blank POST data and $contentType headers', ({ contentType, boundary }) => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
    const guest = {
      getUserAgent: () => '',
      setUserAgent: vi.fn(),
      on: vi.fn(),
      loadURL: vi.fn(async () => undefined),
      setWindowOpenHandler: vi.fn(),
      session: {
        webRequest: { onBeforeRequest: vi.fn() },
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        on: vi.fn(),
      },
    }
    owner.listener('did-attach-webview')({}, guest)
    const open = guest.setWindowOpenHandler.mock.calls[0]![0]
    // The form's submit button, clicked.
    const input = guest.on.mock.calls.find(([name]) => name === 'input-event')![1] as (
      event: unknown,
      input: { type: string },
    ) => void
    input({}, { type: 'mouseDown' })
    const data = [{ type: 'rawData', bytes: Buffer.from('name=value') }]
    const referrer = { url: 'https://example.com/form', policy: 'strict-origin-when-cross-origin' }
    expect(
      open({
        url: 'https://example.com/submit',
        postBody: { data, contentType, boundary },
        referrer,
      }),
    ).toEqual({ action: 'deny' })
    expect(guest.loadURL).toHaveBeenCalledWith('https://example.com/submit', {
      postData: data,
      httpReferrer: referrer,
      extraHeaders: `Content-Type: ${contentType}${boundary ? `; boundary=${boundary}` : ''}`,
    })
    open({ url: 'file:///private/data', postBody: { data, contentType }, referrer })
    expect(guest.loadURL).toHaveBeenCalledOnce()
  })
})

/** A file a page downloads, as far as the window is told of it. */
const file = {
  getURLChain: () => ['https://files.test/get', 'https://cdn.files.test/a.zip'],
  getURL: () => 'https://cdn.files.test/a.zip',
}

function ownerHarness() {
  const listeners = new Map<string, (...args: never[]) => void>()
  function on(
    event: 'will-attach-webview',
    listener: (
      event: Event,
      webPreferences: WebPreferences,
      params: Record<string, string>,
    ) => void,
  ): void
  function on(
    event: 'did-attach-webview',
    listener: (event: Event, webContents: WebContents) => void,
  ): void
  function on(event: string, listener: (...args: never[]) => void): void {
    listeners.set(event, listener)
  }
  return {
    contents: {
      on: vi.fn(on),
    },
    listener(event: string): (...args: any[]) => void {
      const listener = listeners.get(event)
      if (!listener) throw new Error(`Missing ${event} listener`)
      return listener
    },
  }
}
