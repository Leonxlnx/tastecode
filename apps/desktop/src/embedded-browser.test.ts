import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import type { Event, WebContents, WebPreferences } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  browserGuestUrl,
  browserUserAgent,
  configureEmbeddedBrowser,
  setAgentDrivenGuest,
} from './embedded-browser.js'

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

  it('denies permissions and keeps new-window links inside the guest', async () => {
    const owner = ownerHarness()
    configureEmbeddedBrowser(owner.contents)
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
      contents: { id: number },
    ) => void
    const download = (id: number) => {
      const event = { preventDefault: vi.fn() }
      willDownload(event, {}, { id })
      return event.preventDefault
    }
    setAgentDrivenGuest(7, true)
    expect(download(7)).toHaveBeenCalledOnce()
    expect(download(8)).not.toHaveBeenCalled()
    setAgentDrivenGuest(7, false)
    expect(download(7)).not.toHaveBeenCalled()

    const openWindow = guest.setWindowOpenHandler.mock.calls[0]![0]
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
    configureEmbeddedBrowser(owner.contents, { permissions, download })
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
    const item = { getFilename: () => 'a.zip' }
    const embedder = { id: 1 }
    willDownload({ preventDefault: vi.fn() }, item, { id: 33, hostWebContents: embedder })
    expect(download).toHaveBeenCalledExactlyOnceWith(item, embedder)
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
    const beforeRequest = session.webRequest.onBeforeRequest.mock.calls[0]![0]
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

    const beforeRequest = guest.session.webRequest.onBeforeRequest.mock.calls[0]![0]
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
    expect(guestListeners.has('did-start-navigation')).toBe(false)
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
