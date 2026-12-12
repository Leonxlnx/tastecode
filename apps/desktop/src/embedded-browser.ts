import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import type { DownloadItem, Event, Session, WebContents, WebPreferences } from 'electron'
import type { BrowserPermissions } from './browser-permissions.js'

/**
 * The in-app Browser's own session: kept on disk in the app's data folder (Partitions), so
 * sign-ins and site storage last across restarts, and never shared with the app's own window,
 * which runs in the default session.
 */
export const BROWSER_PARTITION = 'persist:harness-browser'
const configuredSessions = new WeakSet<Session>()
let lastConfigured: Session | undefined

/** The Browser's session once anything made it: the one whose cookies a quit writes out. */
export function configuredBrowserSession(): Session | undefined {
  return lastConfigured
}

/** What the Browser's session does beyond refusing: asking for permissions, saving downloads. */
export type BrowserSessionServices = {
  permissions?: BrowserPermissions
  /** A download the user's own tab started; `embedder` is the window that shows the tab. */
  download?: (item: DownloadItem, embedder: WebContents | undefined) => void
}
/** Guests an agent drives now, by webContents id: a download they start is cancelled. */
const agentDrivenGuests = new Set<number>()

/** The renderer says which in-app browser tab an agent drives, and when it stops. */
export function isAgentDrivenGuest(webContentsId: number): boolean {
  return agentDrivenGuests.has(webContentsId)
}

export function setAgentDrivenGuest(webContentsId: number, driven: boolean): void {
  if (driven) agentDrivenGuests.add(webContentsId)
  else agentDrivenGuests.delete(webContentsId)
}

export interface EmbeddedBrowserOwner {
  on(
    event: 'will-attach-webview',
    listener: (
      event: Event,
      webPreferences: WebPreferences,
      params: Record<string, string>,
    ) => void,
  ): unknown
  on(
    event: 'did-attach-webview',
    listener: (event: Event, webContents: WebContents) => void,
  ): unknown
}

/**
 * Configure renderer-owned <webview> guests before any remote content is
 * attached. The page lives in Chromium's guest process, while the UI remains a
 * normal DOM element that follows the sidebar's layout without native overlays.
 */
export function configureEmbeddedBrowser(
  owner: EmbeddedBrowserOwner,
  services: BrowserSessionServices = {},
): void {
  owner.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.allowRunningInsecureContent = false
    // Guest pages are arbitrary sites and dev servers. Like a background tab,
    // they should not run timers and animation frames at full rate while the
    // app window is hidden or minimized. Hidden preview captures use their own
    // unthrottled window.
    webPreferences.backgroundThrottling = true
    webPreferences.contextIsolation = true
    webPreferences.navigateOnDragDrop = false
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.nodeIntegrationInWorker = false
    webPreferences.partition = BROWSER_PARTITION
    webPreferences.plugins = false
    webPreferences.sandbox = true
    webPreferences.spellcheck = false
    webPreferences.webSecurity = true
    // A guest with webviewTag could nest webviews whose will-attach-webview
    // fires on the guest's own webContents — outside this hardening listener.
    webPreferences.webviewTag = false

    if (!isBrowserGuestUrl(params['src'], true)) event.preventDefault()
  })

  owner.on('did-attach-webview', (_event, guest) => {
    configureBrowserSession(guest.session, services)
    guest.setUserAgent(browserUserAgent(guest.getUserAgent()))

    guest.setWindowOpenHandler(({ url, postBody, referrer }) => {
      if (isBrowserGuestUrl(url)) {
        const navigation = postBody
          ? guest.loadURL(url, {
              postData: postBody.data,
              httpReferrer: referrer,
              extraHeaders: `Content-Type: ${postBody.contentType}${
                postBody.boundary ? `; boundary=${postBody.boundary}` : ''
              }`,
            })
          : guest.loadURL(url)
        void navigation.catch((error) => {
          console.warn('[browser] failed to open guest link', error)
        })
      }
      return { action: 'deny' }
    })

    guest.on('will-navigate', (event, url) => {
      if (!isBrowserGuestUrl(url)) event.preventDefault()
    })
    guest.on('will-redirect', (event, url) => {
      if (!isBrowserGuestUrl(url)) event.preventDefault()
    })
    // A guest that still ends up off the web gets unloaded.
    guest.on('did-navigate', (_event, url) => {
      if (!isBrowserGuestUrl(url, true)) {
        void guest.loadURL('about:blank').catch(() => {})
      }
    })
  })
}

export function browserGuestUrl(value: unknown): string {
  if (typeof value !== 'string' || !isBrowserGuestUrl(value)) {
    throw new Error('Invalid browser URL')
  }
  return value
}

function isBrowserGuestUrl(value: unknown, allowBlank = false): value is string {
  if (typeof value !== 'string') return false
  if (allowBlank && value === 'about:blank') return true
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return true
    // Plain HTTP stays loopback-only: dev previews bind 127.0.0.1 (see
    // LoopbackPreviewUrlSchema), while unrestricted HTTP would let a guest
    // page pull link-local metadata endpoints or LAN services into this
    // shared session.
    return url.protocol === 'http:' && isLoopbackHostname(url.hostname)
  } catch {
    return false
  }
}

/**
 * WHATWG parsing already normalizes non-decimal IPv4 spellings, trailing-dot
 * IPs and compressed IPv6 literals, so string checks cover every loopback
 * spelling a URL can carry.
 */
function isLoopbackHostname(hostname: string): boolean {
  if (hostname === '[::1]') return true
  if (/^127(?:\.\d{1,3}){3}$/.test(hostname)) return true
  const domain = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname
  return domain === 'localhost' || domain.endsWith('.localhost')
}

/** The product's name today as Electron writes it in the user agent: without its spaces. */
const NAME_MARKERS = [PRODUCT_NAME, PRODUCT_OS_NAME]
  .map((name) => name.replace(/\s/g, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
  .join('|')

/** The app's own tokens in the user agent: earlier names, the package name and today's name. */
const APP_MARKERS = new RegExp(
  String.raw`\s(?:TasteCode|PersonalHarness|@harness\/desktop|${NAME_MARKERS})\/[\w.-]+`,
  'gi',
)

/** Present the guest as Chromium instead of exposing the Electron shell. */
export function browserUserAgent(value: string): string {
  return value
    .replace(/\sElectron\/[\w.-]+/gi, '')
    .replace(APP_MARKERS, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * Hardens the Browser's session once. Main configures it at start when extensions need it
 * early; otherwise the first guest that attaches does. Every permission is refused except what
 * `services.permissions` asks the user for, and never for a tab an agent drives.
 */
export function configureBrowserSession(
  browserSession: Session,
  services: BrowserSessionServices = {},
): void {
  if (configuredSessions.has(browserSession)) return
  configuredSessions.add(browserSession)
  lastConfigured = browserSession
  // Programmatic loadURL/src changes skip will-navigate. Cancel through the
  // request API: stopping inside did-start-navigation can crash Chromium.
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        details.resourceType === 'mainFrame' &&
        !isBrowserGuestUrl(details.url, true) &&
        !isExtensionBackground(details.url, details.webContents),
    })
  })
  const permissions = services.permissions
  browserSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    permissions
      ? permissions.check(
          permission,
          origin,
          { mediaType: details?.mediaType },
          !contents || agentDrivenGuests.has(contents.id),
        )
      : false,
  )
  browserSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!permissions) {
      callback(false)
      return
    }
    const media = details as {
      mediaTypes?: string[]
      requestingUrl?: string
      isMainFrame?: boolean
    }
    void permissions
      .request(permission, media, {
        url: media?.requestingUrl ?? contents.getURL(),
        isMainFrame: media?.isMainFrame !== false,
        agentDriven: agentDrivenGuests.has(contents.id),
        from: contents,
      })
      .then(callback, () => callback(false))
  })
  // An agent never downloads: a file its page starts is dropped before it is written.
  browserSession.on('will-download', (event, item, contents) => {
    if (contents && agentDrivenGuests.has(contents.id)) {
      event.preventDefault()
      return
    }
    services.download?.(item, contents?.hostWebContents ?? undefined)
  })
}

/** An extension's own background page loads as a main frame of its own, never in a tab. */
function isExtensionBackground(url: string, contents: WebContents | undefined): boolean {
  return url.startsWith('chrome-extension://') && contents?.getType() === 'backgroundPage'
}
