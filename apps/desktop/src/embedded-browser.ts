import { PRODUCT_NAME, PRODUCT_OS_NAME } from '@harness/contracts/product'
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  DownloadItem,
  Event,
  Session,
  WebContents,
  WebPreferences,
} from 'electron'
import { hearAgentDialogs } from './agent-browser-dialogs.js'
import { boundConsoleMessages, endFloodingPage, slowDownPage } from './browser-console.js'
import { isPageUrl, PAGE_SCHEME, projectPages, refuseFileRequest } from './project-pages.js'
import { tellBrowserPage } from './browser-page-notice.js'
import { tellBrowserPageFlooded, type BrowserEmbedder } from './browser-page-state.js'
import type { BrowserPermissions } from './browser-permissions.js'
import {
  isDetachedPopupRequest,
  isFromMainFrame,
  isKeyInput,
  isPopupRequest,
  KEY_HELD_MS,
  LINK_GESTURE_MS,
  MAX_OPEN_POPUPS,
  NO_MORE_DIALOGS,
  PopupGate,
} from './browser-popups.js'

/**
 * The in-app Browser's own session: kept on disk in the app's data folder (Partitions), so
 * sign-ins and site storage last across restarts, and never shared with the app's own window,
 * which runs in the default session.
 */
export const BROWSER_PARTITION = 'persist:harness-browser'

/**
 * The session of every page an agent opens or drives: in memory only (empty at every start),
 * separate from the user's, so it never holds the user's sign-ins, site data, extensions or
 * permissions. Agent tabs are refused every permission and every download.
 */
export const AGENT_BROWSER_PARTITION = 'harness-agent-browser'

/**
 * What a <webview> asks for in its partition attribute to run in the agent's session. Main
 * decides: only this exact value gives the agent session, anything else the user's.
 */
export const AGENT_BROWSER_REQUEST = 'agent'

/**
 * Which of the two Browser sessions a session is. 'unknown': a tab attached in a session main
 * could name as neither (it fails closed: no permissions, no downloads, no agent access).
 */
export type BrowserSessionKind = 'user' | 'agent' | 'unknown'

const configuredSessions = new WeakMap<Session, BrowserSessionKind>()
let userSession: Session | undefined

/** The user's Browser session once anything made it: the one whose cookies a quit writes out. */
export function configuredBrowserSession(): Session | undefined {
  return userSession
}

/** The kind of a configured Browser session; undefined for any other session. */
export function browserSessionKind(value: Session | undefined): BrowserSessionKind | undefined {
  return value ? configuredSessions.get(value) : undefined
}

/**
 * A page an agent may read or drive: a <webview> guest whose session is the agent's. Everything
 * else (a tab in the user's session, the app's own window, a capture window) is refused.
 */
export function isAgentSessionGuest(
  contents: Pick<WebContents, 'getType' | 'session'> | undefined | null,
): boolean {
  return (
    !!contents &&
    contents.getType() === 'webview' &&
    browserSessionKind(contents.session) === 'agent'
  )
}

/** The partition main gives a guest for what its <webview> asked. */
export function guestPartition(requested: unknown): string {
  return requested === AGENT_BROWSER_REQUEST ? AGENT_BROWSER_PARTITION : BROWSER_PARTITION
}

/** What the Browser's session does beyond refusing: asking for permissions, saving downloads. */
export type BrowserSessionServices = {
  permissions?: BrowserPermissions
  /** A download the user's own tab started; `embedder` is the window that shows the tab. */
  download?: (item: DownloadItem, embedder: WebContents | undefined) => void
  /** The agent's session (made from AGENT_BROWSER_PARTITION), to tell a guest's session apart. */
  agentSession?: () => Session
  /** The user's session (made from BROWSER_PARTITION): only a tab in it gets the user's rules. */
  userSession?: () => Session
  /** Pop-up windows (browser-popup-windows.ts); without it every pop-up loads in its own tab. */
  popups?: BrowserPopupWindows
}

/** Makes the window a page's pop-up opens in, and looks after it once it exists. */
export type BrowserPopupWindows = {
  /** The new window's options, for a pop-up `opener` asked for with window.open's features;
      none when no window could show where it is (it loads in the page instead). */
  options(
    opener: WebContents,
    url: string,
    features: string,
  ): BrowserWindowConstructorOptions | undefined
  /** Makes the pop-up's window around the page Chromium made for it, from `options` alone. */
  create(options: BrowserWindowConstructorOptions, contents: WebContents): BrowserWindow
  /** What is wrong with a window as made (frameless, transparent, on top, ...), if anything. */
  problem(window: BrowserWindow): string | undefined
  /** The pop-up's window exists (already guarded like a tab): show it, keep its title, tie it
      to its opener. */
  created(window: BrowserWindow, opener: WebContents): void
  /** For a pop-up's page: the app window that lists its downloads (as a tab's embedder does). */
  embedder(contents: WebContents): WebContents | undefined
}

/** Names a tab's session by identity; anything main can't name is 'unknown'. */
export function guestSessionKind(
  value: Session,
  services: BrowserSessionServices,
): BrowserSessionKind {
  if (services.agentSession && value === services.agentSession()) return 'agent'
  if (services.userSession && value === services.userSession()) return 'user'
  return 'unknown'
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

/** The clicks and key presses on each page (guardBrowserContents). */
const presses = new WeakMap<object, PopupGate>()

/**
 * What a page may do because the user just pressed something on it: a "Copy" button writes to
 * the clipboard, a video's button fills the window. Never by itself (a page could swap what the
 * user is about to paste), and never in a tab an agent drives.
 */
function allowedByPress(
  contents: WebContents | null,
  permission: string,
  isMainFrame: boolean | undefined,
): boolean {
  if (!contents || agentDrivenGuests.has(contents.id)) return false
  if (!presses.get(contents)?.recent(Date.now())) return false
  // Another site's frame on the page writes nothing.
  if (permission === 'clipboard-sanitized-write') return isMainFrame !== false
  // Within the app's window, where the Browser says how to leave it; a pop-up window can't.
  return permission === 'fullscreen' && contents.getType() === 'webview'
}

/** Pages the user leaves without saving, and until when they are not held back. */
const leaving = new WeakMap<object, number>()
/** How long after Leave the user can press the page's own link or button again. */
export const LEAVE_MS = 10_000

/** The user leaves a page with unsaved changes: only a page the window that asks shows. */
export function leaveBrowserPage(
  page: Pick<WebContents, 'getType' | 'hostWebContents' | 'isDestroyed'> | undefined,
  asker: unknown,
): boolean {
  if (!page || page.isDestroyed() || page.getType() !== 'webview') return false
  if (page.hostWebContents !== asker) return false
  leaving.set(page, Date.now() + LEAVE_MS)
  return true
}

export interface EmbeddedBrowserOwner extends Partial<BrowserEmbedder> {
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
    // Read before anything below overwrites it: the renderer's partition attribute.
    const requested = webPreferences.partition ?? params['partition']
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
    webPreferences.partition = guestPartition(requested)
    webPreferences.plugins = false
    webPreferences.sandbox = true
    webPreferences.spellcheck = false
    webPreferences.webSecurity = true
    // A guest with webviewTag could nest webviews whose will-attach-webview
    // fires on the guest's own webContents — outside this hardening listener.
    webPreferences.webviewTag = false
    // Electron derives this from the element's allowpopups attribute; main decides instead. With
    // it, a page's window.open reaches the window-open handler (guardBrowserContents), which
    // opens a pop-up window only under its own rules.
    ;(webPreferences as WebPreferences & { disablePopups?: boolean }).disablePopups = false
    // A page's alert and confirm boxes stop the whole window: from its second on, a box offers
    // to have no more of them (Electron keeps that until the page is closed). An agent's page
    // shows none (agent-browser-dialogs.ts).
    webPreferences.safeDialogs = true
    webPreferences.safeDialogsMessage = NO_MORE_DIALOGS
    webPreferences.disableDialogs = webPreferences.partition === AGENT_BROWSER_PARTITION
    // A page in full screen fills the app's window, not the whole screen (main.ts has the same).
    webPreferences.disableHtmlFullscreenWindowResize = true

    // A chat's own page (project-pages.ts) only in the user's own tab, never the agent's.
    const userTab = webPreferences.partition === BROWSER_PARTITION
    const src = params['src']
    if (!isBrowserGuestUrl(src, true) && !(userTab && isPageUrl(src))) event.preventDefault()
  })

  owner.on('did-attach-webview', (_event, guest) => {
    // A tab only gets the user's rules (permission prompts, downloads) in the user's own session.
    const kind = guestSessionKind(guest.session, services)
    if (kind === 'unknown')
      console.warn(
        '[browser] a tab attached in a session that is neither the user’s nor the agent’s: no permissions, no downloads',
      )
    configureBrowserSession(guest.session, services, kind)
    guardBrowserContents(guest, services)
    if (kind === 'agent') hearAgentDialogs(guest)
    // Every console message of a tab reaches the window; a page logging in a loop froze it.
    // The window hears at once that the page flooded, so that it does not load it again by
    // itself at the next start (browser-page-state.ts).
    const embedder = owner.send && owner.isDestroyed ? (owner as BrowserEmbedder) : null
    boundConsoleMessages(guest, {
      slowDown: () => {
        slowDownPage(guest)
        if (embedder) tellBrowserPageFlooded(guest, embedder)
      },
      endPage: () => endFloodingPage(guest),
    })
  })
}

/**
 * The guards every page of the Browser gets, a tab's and a pop-up's alike: the Chromium user
 * agent, the navigation rules, and what it may open. A pop-up (window.open asking for a window,
 * right after a real input on the page, http or https, or empty at first) opens as a child window through
 * `services.popups` in the opener's session and gets these same guards; anything else a page opens
 * right after an input on it (a link's target=_blank, a middle-click) loads in the page itself.
 * Without an input (a page's timer or script on its own) a page in the user's session opens
 * nothing at all, as before pop-up windows: window.open gets null and the page stays.
 */
export function guardBrowserContents(
  contents: WebContents,
  services: BrowserSessionServices = {},
): void {
  contents.setUserAgent(browserUserAgent(contents.getUserAgent()))
  const gate = new PopupGate()
  // Every click or key press on the page, its frames from other sites included, for what loads in
  // the page (a link to a new tab, a middle-click). Electron's input-event reports only the page's
  // own frame; before-mouse-event and before-input-event also see input routed into a frame that
  // runs in another process. A pop-up window still needs an input-event (`gate`). Keys reach
  // `pressed` from before-input-event only, so its key-downs and key-ups name keys the same way.
  const pressed = new PopupGate(LINK_GESTURE_MS, KEY_HELD_MS)
  presses.set(contents, pressed)
  contents.on('input-event', (_event, input) => {
    const now = Date.now()
    gate.noteInput(input, now)
    if (!isKeyInput(input.type)) pressed.noteInput(input, now)
  })
  // The link under the pointer, and the one the last click pressed ('' for none, or a key).
  let pointed = ''
  let pressedLink = ''
  contents.on('update-target-url', (_event, url) => {
    pointed = url
  })
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') pressedLink = pointed
    pressed.noteInput(mouse, Date.now())
  })
  contents.on('before-input-event', (_event, key) => {
    const now = Date.now()
    const input = {
      type: key.type,
      keyCode: key.code,
      modifiers: key.isAutoRepeat ? ['isautorepeat'] : [],
    }
    pressedLink = ''
    pressed.noteInput(input, now)
    // A key-up also ends the key for the pop-up gate (a key-up only ever clears a key).
    if (key.type === 'keyUp') gate.noteInput(input, now)
  })
  let openPopups = 0
  /** The pop-up windows this page's requests made: any other window Electron reports is closed. */
  const adopted = new WeakSet<BrowserWindow>()

  /**
   * Electron calls this instead of making the window itself (its own window would take the
   * page's features string): the window is built from our options only, checked as made, and
   * closed at once when it is not exactly what a pop-up must be. Without a page Chromium made
   * in the opener's session (Electron's path for a window without an opener) nothing is made
   * and nothing loads.
   */
  const adopt = (
    popups: BrowserPopupWindows,
    options: BrowserWindowConstructorOptions,
    child: WebContents | undefined,
    unnamed: boolean,
  ): WebContents | undefined => {
    if (!child) {
      console.warn('[browser] refused a pop-up Electron would make outside its opener')
      return undefined
    }
    const window = popups.create(options, child)
    adopted.add(window)
    const kind = browserSessionKind(child.session)
    // An empty document has the origin of the frame that opened it, from the start.
    const stray = unnamed && !isFromMainFrame(child.mainFrame?.origin, contents.mainFrame?.origin)
    const problem =
      kind !== 'user' || kind !== browserSessionKind(contents.session)
        ? 'not in its opener’s session'
        : stray
          ? 'asked for by a frame of another site'
          : popups.problem(window)
    if (problem) {
      console.warn(`[browser] closed a pop-up window: ${problem}`)
      // The press was on the page, not on that frame: the page's own pop-up may still use it.
      if (stray) {
        gate.giveBack()
        pressed.giveBack()
      }
      // Never shown (it is only shown from `created`). Destroyed once Electron has tied the
      // page to its opener, so its own clean-up sees the page go rather than find it gone.
      process.nextTick(() => {
        if (!window.isDestroyed()) window.destroy()
      })
      return child
    }
    openPopups += 1
    window.once('closed', () => {
      openPopups -= 1
    })
    guardBrowserContents(window.webContents, services)
    popups.created(window, contents)
    return window.webContents
  }

  /**
   * An address the page may not go to, said to the window (a click that does nothing says
   * nothing): each time after an input on the page, and once for a document without one, so a
   * page's own script can't keep saying it.
   */
  let saidRefused = false
  const refused = (url: string) => {
    if (saidRefused && !pressed.recent(Date.now())) return
    saidRefused = true
    tellBrowserPage(contents, 'refused', url)
  }

  contents.setWindowOpenHandler(({ url, postBody, referrer, disposition, features }) => {
    // An empty pop-up that gets its address a moment later (many "Sign in" buttons): a window of
    // its own or nothing. Loaded in the page it would replace the page that asked.
    const blank = url === 'about:blank'
    if (!blank && !isBrowserGuestUrl(url)) {
      // A script's own address (javascript:, about:) was never a page to go to.
      if (pressed.recent(Date.now()) && !/^(?:javascript|about):/i.test(url)) refused(url)
      return { action: 'deny' }
    }
    // Chromium sends no referrer from an https page to an empty one, so nothing says yet which
    // frame asked: `adopt` reads it from the window's own document, before it is ever shown. A
    // frame of another site that was refused so gets no second try from the same press.
    const unnamed = blank && !referrer?.url
    const popups = services.popups
    const kind = browserSessionKind(contents.session)
    const now = Date.now()
    if (
      popups &&
      isPopupRequest(disposition) &&
      !postBody &&
      // Only a page in the user's session: an agent's page opens no window it could drive.
      kind === 'user' &&
      // A window that keeps its opener (one without may be made outside its session).
      !isDetachedPopupRequest(features) &&
      // Asked by the main frame's document, not by a frame of another site on the page.
      (unnamed ? !gate.givenBack : isFromMainFrame(referrer?.url, contents.mainFrame?.origin))
    ) {
      if (gate.take(now)) {
        // The press is used: it loads nothing else in the page either.
        pressed.take(now)
        // Enough of this page's pop-ups are open: this one opens nothing.
        if (openPopups >= MAX_OPEN_POPUPS) return { action: 'deny' }
        const options = popups.options(contents, url, features)
        if (options)
          return {
            action: 'allow',
            outlivesOpener: false,
            overrideBrowserWindowOptions: options,
            // Electron hands the page it made as `webContents` (left out of its typings), and
            // ignores the result when it made none (its typings ask for a WebContents).
            createWindow: (made) =>
              adopt(
                popups,
                options,
                (made as { webContents?: WebContents }).webContents,
                unnamed,
              ) as WebContents,
          }
      } else if (!pressed.recent(now)) {
        // Without a click or key press of its own it opens nothing: no window, and it does not
        // replace the page either. A press that gives no window (inside a frame of another
        // site, or more than POPUP_GESTURE_MS ago) loads it in the page, as before pop-ups.
        return { action: 'deny' }
      }
    } else if (kind !== 'agent' && !pressed.recent(now)) {
      // Anything else loads in the page only right after an input on it; a page's script on its
      // own opens nothing. An agent's tab keeps loading what it asks for: the agent's clicks are
      // script clicks, never input events.
      return { action: 'deny' }
    }
    if (blank) return { action: 'deny' }
    const navigation = postBody
      ? contents.loadURL(url, {
          postData: postBody.data,
          httpReferrer: referrer,
          extraHeaders: `Content-Type: ${postBody.contentType}${
            postBody.boundary ? `; boundary=${postBody.boundary}` : ''
          }`,
        })
      : contents.loadURL(url)
    void navigation.catch((error) => {
      console.warn('[browser] failed to open guest link', error)
    })
    return { action: 'deny' }
  })
  contents.on('did-create-window', (window) => {
    // Every pop-up window is made through `adopt` (Electron then reports none here); a window
    // Electron made on its own from the page's request is closed before anything else.
    if (adopted.has(window)) return
    console.warn('[browser] closed a window the page opened outside the pop-up rules')
    window.destroy()
  })

  // A chat's own page stays in the user's own tab: the app opens it there, and a page moves only
  // to another page of the same chat's folder (same grant). The web never reaches one.
  const userTab = () => browserSessionKind(contents.session) === 'user'
  const samePages = (url: string) => {
    try {
      return new URL(url).host === new URL(contents.getURL()).host && isPageUrl(contents.getURL())
    } catch {
      return false
    }
  }
  contents.on('will-navigate', (event, url) => {
    if (isBrowserGuestUrl(url)) return
    if (userTab() && isPageUrl(url) && samePages(url)) return
    event.preventDefault()
    refused(url)
  })
  contents.on('will-redirect', (event, url) => {
    if (isBrowserGuestUrl(url)) return
    event.preventDefault()
    // A server's answer to a load, one each: the load that led there ends without a page.
    if (event.isMainFrame) tellBrowserPage(contents, 'refused', url)
  })
  // A page with unsaved changes asks before it is left (beforeunload). Electron shows no
  // question of its own: it keeps the page up without a word. The window asks the user (a
  // question from here would stop every window until it is answered), and loads the address
  // again once he leaves. Nobody is there to answer for an agent's page: it is left.
  contents.on('will-prevent-unload', (event) => {
    // A pop-up window's page is never held back (browser-popup-windows.ts).
    if (!contents.hostWebContents) return
    const now = Date.now()
    if (!userTab() || (leaving.get(contents) ?? 0) > now) {
      event.preventDefault()
      return
    }
    // The link the user pressed; a page that moves by itself nearly always reloads (a dev server).
    const to = pressed.recent(now) ? pressedLink : contents.getURL()
    tellBrowserPage(contents, 'unsaved', isBrowserGuestUrl(to) || samePages(to) ? to : '')
  })
  contents.on('did-navigate', (_event, url) => {
    // Another document in the main frame: a gesture on the last one opens nothing here.
    gate.reset()
    pressed.reset()
    pointed = ''
    pressedLink = ''
    leaving.delete(contents)
    saidRefused = false
    // A page that still ends up off the web gets unloaded.
    if (!isBrowserGuestUrl(url, true) && !(userTab() && isPageUrl(url))) {
      void contents.loadURL('about:blank').catch(() => {})
      return
    }
    if (isPageUrl(url)) shown.add(new URL(url).host)
    else suspendShown()
  })
  // The chat pages this tab showed (project-pages.ts). On the web they answer nothing, so no web
  // page can load one; only the tab's own way back (Back, reload) opens one again, from before
  // its request is made. A way back that ends elsewhere closes it again.
  const shown = new Set<string>()
  const suspendShown = () => {
    for (const grant of shown) projectPages.suspend(grant)
  }
  contents.on('did-start-navigation', ({ url, isMainFrame }) => {
    if (!isMainFrame || !isPageUrl(url)) return
    const grant = new URL(url).host
    if (shown.has(grant)) projectPages.resume(grant)
  })
  contents.on('did-stop-loading', () => {
    if (shown.size && !isPageUrl(contents.getURL())) suspendShown()
  })
  // And nothing at all once it closes.
  contents.on('destroyed', () => {
    for (const grant of shown) projectPages.revoke(grant)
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
 * `services.permissions` asks the user for, and never for a tab an agent drives. The agent's
 * session (`kind` 'agent') and a session main could not name ('unknown') get the same request
 * guard, refuse every permission without asking and drop every download. A session keeps the
 * kind it was first configured with.
 */
/** The requests the Browser's request guard sees: page loads of any address. */
export const MAIN_FRAME_REQUESTS = { urls: ['<all_urls>'], types: ['mainFrame' as const] }

export function configureBrowserSession(
  browserSession: Session,
  services: BrowserSessionServices = {},
  kind: BrowserSessionKind = 'user',
): void {
  if (configuredSessions.has(browserSession)) return
  configuredSessions.set(browserSession, kind)
  if (kind === 'user') userSession = browserSession
  // Programmatic loadURL/src changes skip will-navigate. Cancel through the
  // request API: stopping inside did-start-navigation can crash Chromium.
  // Only page loads are ever cancelled, so only page loads are asked about. Without the filter
  // every request of every Browser page waited for this callback on the main process: a page
  // fetching in a loop (about 600 requests a second) made the app window answer about 20 times
  // slower.
  browserSession.webRequest.onBeforeRequest(MAIN_FRAME_REQUESTS, (details, callback) => {
    callback({
      cancel:
        details.resourceType === 'mainFrame' &&
        !isBrowserGuestUrl(details.url, true) &&
        !(kind === 'user' && isPageUrl(details.url)) &&
        !isExtensionBackground(details.url, details.webContents),
    })
  })
  // No file: request at all, of any kind (page, frame, picture, script) and to any host: a
  // file://host/... address would reach another machine over the network. A chat's pages come
  // from the app's own scheme, which only the user's session serves.
  browserSession.protocol?.handle('file', refuseFileRequest)
  if (kind === 'user')
    browserSession.protocol?.handle(PAGE_SCHEME, (request) => projectPages.serve(request))
  if (kind !== 'user') {
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    )
    browserSession.on('will-download', (event) => event.preventDefault())
    return
  }
  const permissions = services.permissions
  browserSession.setPermissionCheckHandler(
    (contents, permission, origin, details) =>
      allowedByPress(contents, permission, details?.isMainFrame) ||
      (permissions
        ? permissions.check(
            permission,
            origin,
            { mediaType: details?.mediaType },
            !contents || agentDrivenGuests.has(contents.id),
          )
        : false),
  )
  browserSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const media = details as {
      mediaTypes?: string[]
      requestingUrl?: string
      isMainFrame?: boolean
    }
    if (allowedByPress(contents, permission, media?.isMainFrame)) {
      callback(true)
      return
    }
    if (!permissions) {
      callback(false)
      return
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
    // Listed (and cancellable) in the app window that shows the page: a tab's embedder, or
    // for a pop-up the app window it belongs to. A download no window would list is dropped,
    // never saved unseen.
    const embedder =
      contents?.hostWebContents ?? (contents ? services.popups?.embedder(contents) : undefined)
    if (!embedder) {
      console.warn('[browser] dropped a download no window would list')
      event.preventDefault()
      return
    }
    services.download?.(item, embedder)
    // The address asked for, not the one a redirect led to: the window compares it with its own.
    if (contents) tellBrowserPage(contents, 'download', item.getURLChain()[0] ?? item.getURL())
  })
}

/** An extension's own background page loads as a main frame of its own, never in a tab. */
function isExtensionBackground(url: string, contents: WebContents | undefined): boolean {
  return url.startsWith('chrome-extension://') && contents?.getType() === 'backgroundPage'
}
