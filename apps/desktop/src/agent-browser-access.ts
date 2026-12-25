import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { agentLoadFailed } from './agent-browser-answer.js'
import { takeAgentDialogs, type AgentDialog } from './agent-browser-dialogs.js'
import { browserGuestUrl, isAgentSessionGuest, setAgentDrivenGuest } from './embedded-browser.js'

/**
 * The only way an agent's command reaches a page: the window names a guest by its webContents
 * id and main checks here that it is a <webview> in the agent's session before anything runs.
 * A tab in the user's session (signed in), the app's own window or any other webContents is
 * refused, so no agent command can read, drive or capture the user's pages, whatever the
 * window asks.
 */

/** What the window may ask main to do on an agent's page. */
export type AgentBrowserAct = (
  | { kind: 'page' }
  /** The page after a click: once a navigation the click started has committed. */
  | { kind: 'settled' }
  | { kind: 'script'; code: string }
  | { kind: 'isolated'; code: string }
  | { kind: 'capture' }
  | { kind: 'load'; url: string }
) & { commandId?: string }

export const NOT_AGENT_TAB = 'Not an agent browser tab'
export const ACT_CANCELLED = 'The browser command was cancelled.'
const MAX_SCRIPT = 40_000
const MAX_COMMAND_ID = 256
const MAX_CANCELLED_IDS = 256

/** The agent's field check and typing run in a JavaScript world of their own: a page can
    replace its own querySelector or property descriptors, but not the ones this world sees. */
export const AGENT_BROWSER_WORLD = 1_917

type Guest = Pick<
  WebContents,
  | 'getType'
  | 'session'
  | 'getURL'
  | 'getTitle'
  | 'executeJavaScript'
  | 'executeJavaScriptInIsolatedWorld'
  | 'capturePage'
  | 'loadURL'
  | 'isDestroyed'
  | 'isLoading'
  | 'isLoadingMainFrame'
  | 'on'
  | 'removeListener'
>

/** The guest an agent may use, or an error. `lookup` is webContents.fromId. */
export function agentGuest<T extends Guest>(id: unknown, lookup: (id: number) => T | undefined): T {
  if (!Number.isSafeInteger(id)) throw new Error(NOT_AGENT_TAB)
  const guest = lookup(id as number)
  if (!guest || guest.isDestroyed() || !isAgentSessionGuest(guest)) throw new Error(NOT_AGENT_TAB)
  return guest
}

function parseCommandId(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && value.length > 0 && value.length <= MAX_COMMAND_ID) return value
  throw new Error('Invalid agent browser request')
}

export function parseAgentAct(value: unknown): AgentBrowserAct {
  const act = value as Partial<Record<string, unknown>> | null
  const kind = typeof act === 'object' && act !== null ? act['kind'] : undefined
  const commandId =
    typeof act === 'object' && act !== null ? parseCommandId(act['commandId']) : undefined
  const withId = commandId !== undefined ? { commandId } : {}
  if (kind === 'page' || kind === 'settled' || kind === 'capture') return { kind, ...withId }
  if (kind === 'script' || kind === 'isolated') {
    const code = act!['code']
    if (typeof code === 'string' && code.length <= MAX_SCRIPT) return { kind, code, ...withId }
  }
  if (kind === 'load') return { kind, url: browserGuestUrl(act!['url']), ...withId }
  throw new Error('Invalid agent browser request')
}

type ActTrack = { signal?: AbortSignal; done: () => void }

/** Tracks in-flight and recently cancelled agent commands so a timed-out or stopped act never runs late. */
class AgentActRegistry {
  private readonly inFlight = new Map<string, Set<AbortController>>()
  private readonly cancelled = new Set<string>()

  begin(commandId: string | undefined): ActTrack {
    if (commandId === undefined) return { done: () => undefined }
    const controller = new AbortController()
    if (this.cancelled.has(commandId)) {
      controller.abort()
      return { signal: controller.signal, done: () => undefined }
    }
    let group = this.inFlight.get(commandId)
    if (!group) {
      group = new Set()
      this.inFlight.set(commandId, group)
    }
    group.add(controller)
    return {
      signal: controller.signal,
      done: () => {
        group?.delete(controller)
        if (group && group.size === 0) this.inFlight.delete(commandId)
      },
    }
  }

  cancel(commandId: string): void {
    this.cancelled.add(commandId)
    if (this.cancelled.size > MAX_CANCELLED_IDS) {
      const oldest = this.cancelled.values().next().value
      if (oldest !== undefined) this.cancelled.delete(oldest)
    }
    const group = this.inFlight.get(commandId)
    if (!group) return
    this.inFlight.delete(commandId)
    for (const controller of group) controller.abort()
  }
}

/** The part of Electron's ipcMain the handlers below use. */
export type AgentBrowserIpc = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Electron's own listener type
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void
}

/**
 * The window's calls for the in-app browser tab an agent drives. Only a tab in the agent's
 * own session can be driven: a tab in the user's session, the app's window or a pop-up window is
 * refused, so an agent never acts with the user's sign-ins. `lookup` is webContents.fromId.
 */
export function handleAgentBrowserIpc(
  ipc: AgentBrowserIpc,
  requireOwnRenderer: (contents: WebContents) => void,
  lookup: (id: number) => Guest | undefined,
): void {
  const registry = new AgentActRegistry()

  ipc.handle('harness:agentBrowserGuest', (event, webContentsId: unknown, driven: unknown) => {
    requireOwnRenderer(event.sender)
    if (!Number.isSafeInteger(webContentsId) || typeof driven !== 'boolean')
      throw new Error('Invalid agent browser guest')
    // Letting go of a tab is always allowed (it may already be gone).
    if (driven) agentGuest(webContentsId, lookup)
    setAgentDrivenGuest(webContentsId as number, driven)
  })

  ipc.handle('harness:agentBrowserCancel', (event, commandId: unknown) => {
    requireOwnRenderer(event.sender)
    if (
      typeof commandId !== 'string' ||
      commandId.length === 0 ||
      commandId.length > MAX_COMMAND_ID
    )
      throw new Error('Invalid agent browser command')
    registry.cancel(commandId)
  })

  // Every read or action of an agent's command on its page runs here, after the session check.
  ipc.handle(
    'harness:agentBrowserIsolated',
    async (event, webContentsId: unknown, code: unknown, commandId?: unknown) => {
      requireOwnRenderer(event.sender)
      const act = parseAgentAct({
        kind: 'isolated',
        code,
        ...(commandId !== undefined ? { commandId } : {}),
      })
      const guest = agentGuest(webContentsId, lookup)
      const track = registry.begin(act.commandId)
      try {
        return await runAgentAct(guest, act, track.signal)
      } finally {
        track.done()
      }
    },
  )
  ipc.handle('harness:agentBrowserAct', async (event, webContentsId: unknown, value: unknown) => {
    requireOwnRenderer(event.sender)
    const act = parseAgentAct(value)
    const guest = agentGuest(webContentsId, lookup)
    const track = registry.begin(act.commandId)
    try {
      if (act.kind !== 'load') return await runAgentAct(guest, act, track.signal)
      // A page that does not load is the page's failure, not the app's: a warning, as the
      // Browser's other page events are, and an answer the window turns back into the rejection
      // the agent's command reports (agent-browser-answer.ts).
      try {
        return await runAgentAct(guest, act, track.signal)
      } catch (error) {
        if (track.signal?.aborted) return agentLoadFailed(ACT_CANCELLED)
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[browser] an agent's page did not load: ${message}`)
        return agentLoadFailed(message)
      }
    } finally {
      track.done()
    }
  })
}

/** The boxes the page showed since the last answer, if any. */
function dialogsOf(guest: Guest): { dialogs?: AgentDialog[] } {
  const dialogs = takeAgentDialogs(guest)
  return dialogs.length ? { dialogs } : {}
}

function ensureActive(guest: Pick<Guest, 'isDestroyed'>, signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(ACT_CANCELLED)
  if (guest.isDestroyed()) throw new Error(NOT_AGENT_TAB)
}

/** How often a page that loads is looked at again. */
const LOOK_AGAIN_MS = 100

/**
 * Waits until the guest finishes loading in a cancelable way before calling Electron's
 * executeJavaScript / executeJavaScriptInIsolatedWorld. Those Electron methods otherwise queue
 * an uncancelable internal did-stop-loading wait, so a timed-out or stopped click would still
 * execute later once the slow load finished. It waits for the page itself: a frame in it that
 * keeps loading (an ad, a chat widget) must not hold a click back. No event says that the page
 * is done while one does (did-stop-loading waits for every frame), so it is looked at as well.
 */
async function waitUntilNotLoading(guest: Guest, signal?: AbortSignal): Promise<void> {
  ensureActive(guest, signal)
  const on = guest.on.bind(guest) as (name: string, listener: (...args: any[]) => void) => unknown
  const off = guest.removeListener.bind(guest) as (
    name: string,
    listener: (...args: any[]) => void,
  ) => unknown
  while (guest.isLoadingMainFrame()) {
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        cleanup()
        resolve()
      }
      const gone = () => {
        cleanup()
        reject(new Error(NOT_AGENT_TAB))
      }
      const abort = () => {
        cleanup()
        reject(new Error(ACT_CANCELLED))
      }
      const look = setInterval(() => {
        if (guest.isDestroyed()) gone()
        else if (!guest.isLoadingMainFrame()) done()
      }, LOOK_AGAIN_MS)
      const cleanup = () => {
        clearInterval(look)
        off('did-stop-loading', done)
        off('destroyed', gone)
        signal?.removeEventListener('abort', abort)
      }
      on('did-stop-loading', done)
      on('destroyed', gone)
      signal?.addEventListener('abort', abort, { once: true })
    })
    ensureActive(guest, signal)
  }
}

/** Runs one checked act on the agent's page. */
export async function runAgentAct(
  guest: Guest,
  act: AgentBrowserAct,
  signal?: AbortSignal,
): Promise<unknown> {
  ensureActive(guest, signal)
  switch (act.kind) {
    case 'page':
      return { url: guest.getURL(), title: guest.getTitle(), ...dialogsOf(guest) }
    case 'settled':
      return {
        ...(await settledPage(guest, SETTLE_START_MS, SETTLE_MAX_MS, signal)),
        ...dialogsOf(guest),
      }
    case 'script':
      await waitUntilNotLoading(guest, signal)
      return guest.executeJavaScript(act.code)
    case 'isolated':
      await waitUntilNotLoading(guest, signal)
      return guest.executeJavaScriptInIsolatedWorld(AGENT_BROWSER_WORLD, [{ code: act.code }])
    case 'capture':
      return (await guest.capturePage()).toDataURL()
    case 'load':
      return loadAgentPage(guest, act.url, signal)
  }
}

/** How long a -3 load waits for a replacement main-frame navigation before failing. */
export const LOAD_REDIRECT_START_MS = 100
/** How long a replacement main-frame navigation started during load may take to finish. */
export const LOAD_REDIRECT_MAX_MS = 15_000

function isAbortError(error: unknown): boolean {
  const { errno, code, message } = (error ?? {}) as {
    errno?: unknown
    code?: unknown
    message?: unknown
  }
  return (
    errno === -3 ||
    code === 'ERR_ABORTED' ||
    (typeof message === 'string' && /\bERR_ABORTED \(-3\)/.test(message))
  )
}

function normalizeUrl(url: string): string {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}

function navStartInfo(
  event: unknown,
  urlArg?: unknown,
  isInPlaceArg?: unknown,
  isMainFrameArg?: unknown,
) {
  const details =
    typeof event === 'object' && event !== null ? (event as Record<string, unknown>) : {}
  const url =
    typeof urlArg === 'string' ? urlArg : typeof details['url'] === 'string' ? details['url'] : ''
  const isInPlace = typeof isInPlaceArg === 'boolean' ? isInPlaceArg : details['isInPlace'] === true
  const isMainFrame =
    typeof isMainFrameArg === 'boolean' ? isMainFrameArg : details['isMainFrame'] === true
  return { url, isInPlace, isMainFrame }
}

type LoadingGuest = Pick<
  Guest,
  'loadURL' | 'getURL' | 'getTitle' | 'isDestroyed' | 'isLoading' | 'on' | 'removeListener'
>

/**
 * Loads a URL in an agent tab, following client-side redirects (location.replace / meta refresh)
 * that start while the initial page is still loading. Electron rejects loadURL() with -3
 * (ERR_ABORTED) when another main-frame navigation replaces it, or resolves before the redirect
 * commits; we track replacement navigations from before loadURL() and report success only once
 * the replacement commits and finishes without error. Real failures, user cancellations (Stop
 * with no replacement navigation), timeouts, and command cancellations still fail.
 */
export async function loadAgentPage(
  guest: LoadingGuest,
  url: string,
  signal?: AbortSignal,
  startMs = LOAD_REDIRECT_START_MS,
  maxMs = LOAD_REDIRECT_MAX_MS,
): Promise<{ url: string; title: string }> {
  ensureActive(guest, signal)
  const on = guest.on.bind(guest) as (name: string, listener: (...args: any[]) => void) => unknown
  const off = guest.removeListener.bind(guest) as (
    name: string,
    listener: (...args: any[]) => void,
  ) => unknown
  const asked = normalizeUrl(url)
  let navCount = 0
  let replacementStarted = false
  let replacementCommitted = false
  let replacementDone = false
  let replacementStopped = false
  let mainFailure: Error | null = null
  let destroyed = false
  let wake: (() => void) | null = null
  const notify = () => wake?.()

  const onStartNav = (
    event: unknown,
    navUrl?: unknown,
    isInPlace?: unknown,
    isMainFrame?: unknown,
  ) => {
    const info = navStartInfo(event, navUrl, isInPlace, isMainFrame)
    if (!info.isMainFrame || info.isInPlace) return
    navCount += 1
    if (navCount > 1 || (info.url && normalizeUrl(info.url) !== asked)) {
      replacementStarted = true
      replacementCommitted = false
      replacementDone = false
      replacementStopped = false
      mainFailure = null
      notify()
    }
  }
  const onNavigate = () => {
    if (!replacementStarted) return
    replacementCommitted = true
    notify()
  }
  const onFinishLoad = () => {
    if (!replacementStarted || !replacementCommitted) return
    replacementDone = true
    notify()
  }
  const onStopLoading = () => {
    if (!replacementStarted || guest.isLoading()) return
    if (replacementCommitted) replacementDone = true
    else replacementStopped = true
    notify()
  }
  const onFailLoad = (
    _event: unknown,
    errorCode: unknown,
    errorDescription: unknown,
    validatedURL: unknown,
    isMainFrame: unknown,
  ) => {
    if (isMainFrame !== true || errorCode === -3) return
    mainFailure = new Error(`${errorDescription} (${errorCode}) loading '${validatedURL}'`)
    notify()
  }
  const onDestroyed = () => {
    destroyed = true
    notify()
  }
  const onAbort = () => notify()

  const waitForState = (check: () => boolean, ms: number) => {
    if (check()) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      const finish = (matched: boolean) => {
        clearTimeout(timer)
        wake = null
        resolve(matched)
      }
      const timer = setTimeout(() => finish(check()), ms)
      wake = () => {
        if (check()) finish(true)
      }
    })
  }

  on('did-start-navigation', onStartNav)
  on('did-navigate', onNavigate)
  on('did-finish-load', onFinishLoad)
  on('did-stop-loading', onStopLoading)
  on('did-fail-load', onFailLoad)
  on('destroyed', onDestroyed)
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    let loadError: unknown
    let failed = false
    try {
      await guest.loadURL(url)
    } catch (error) {
      failed = true
      loadError = error
    }
    if (signal?.aborted) throw new Error(ACT_CANCELLED)
    if (destroyed || guest.isDestroyed()) throw new Error(NOT_AGENT_TAB)

    if (failed) {
      if (!isAbortError(loadError)) throw loadError
      if (mainFailure) throw mainFailure
      if (!replacementStarted) {
        await waitForState(
          () =>
            replacementStarted ||
            mainFailure !== null ||
            destroyed ||
            guest.isDestroyed() ||
            signal?.aborted === true,
          startMs,
        )
      }
      if (signal?.aborted) throw new Error(ACT_CANCELLED)
      if (destroyed || guest.isDestroyed()) throw new Error(NOT_AGENT_TAB)
      if (mainFailure) throw mainFailure
      if (!replacementStarted) throw loadError
    } else if (!replacementStarted || (replacementCommitted && replacementDone)) {
      return { url: guest.getURL(), title: guest.getTitle() }
    }

    const settled = await waitForState(
      () =>
        (replacementCommitted && replacementDone) ||
        replacementStopped ||
        mainFailure !== null ||
        destroyed ||
        guest.isDestroyed() ||
        signal?.aborted === true,
      maxMs,
    )
    if (signal?.aborted) throw new Error(ACT_CANCELLED)
    if (destroyed || guest.isDestroyed()) throw new Error(NOT_AGENT_TAB)
    if (mainFailure) throw mainFailure
    if (settled && replacementCommitted && replacementDone) {
      return { url: guest.getURL(), title: guest.getTitle() }
    }
    throw failed ? loadError : new Error(`ERR_TIMED_OUT (-7) loading '${guest.getURL() || url}'`)
  } finally {
    off('did-start-navigation', onStartNav)
    off('did-navigate', onNavigate)
    off('did-finish-load', onFinishLoad)
    off('did-stop-loading', onStopLoading)
    off('did-fail-load', onFailLoad)
    off('destroyed', onDestroyed)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** How long a click has to start a navigation before its page counts as staying. */
export const SETTLE_START_MS = 400
/** How long a navigation a click started may take to commit; after it, the address is unknown. */
export const SETTLE_MAX_MS = 10_000

type Settling = Pick<Guest, 'getURL' | 'getTitle' | 'isLoadingMainFrame' | 'on' | 'removeListener'>

/**
 * The page after a click. A link's click starts its navigation after the click's script has
 * returned, so the address read at once is still the page being left (the server's grant for
 * the turn's Browser steps went by that address). This waits until a main-frame navigation
 * that starts within SETTLE_START_MS has committed, failed or stopped, and reads the address
 * then. One that has not committed after SETTLE_MAX_MS gives an empty address: the server
 * then treats the site as unknown and asks.
 */
export async function settledPage(
  guest: Settling,
  startMs = SETTLE_START_MS,
  maxMs = SETTLE_MAX_MS,
  signal?: AbortSignal,
): Promise<{ url: string; title: string }> {
  if (signal?.aborted) throw new Error(ACT_CANCELLED)
  const on = guest.on.bind(guest) as (name: string, listener: (...args: any[]) => void) => unknown
  const off = guest.removeListener.bind(guest) as (
    name: string,
    listener: (...args: any[]) => void,
  ) => unknown
  const wait = (names: string[], ms: number, accept: (...args: any[]) => boolean = () => true) =>
    new Promise<boolean>((resolve, reject) => {
      const listener = (...args: any[]) => {
        if (accept(...args)) done(true)
      }
      const onAbort = () => {
        cleanup()
        reject(new Error(ACT_CANCELLED))
      }
      const cleanup = () => {
        clearTimeout(timer)
        for (const name of names) off(name, listener)
        signal?.removeEventListener('abort', onAbort)
      }
      const timer = setTimeout(() => done(false), ms)
      const done = (happened: boolean) => {
        cleanup()
        resolve(happened)
      }
      for (const name of names) on(name, listener)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  // Electron: did-start-navigation(event, url, isInPlace, isMainFrame).
  const started =
    guest.isLoadingMainFrame() ||
    (await wait(['did-start-navigation'], startMs, (event, url, isInPlace, isMainFrame) => {
      const info = navStartInfo(event, url, isInPlace, isMainFrame)
      return info.isMainFrame && !info.isInPlace
    }))
  if (signal?.aborted) throw new Error(ACT_CANCELLED)
  // The page itself: a frame in it that keeps loading ends in none of these.
  if (started && guest.isLoadingMainFrame()) {
    const ended = await wait(['did-navigate', 'did-fail-load', 'did-stop-loading'], maxMs)
    if (signal?.aborted) throw new Error(ACT_CANCELLED)
    if (!ended) return { url: '', title: guest.getTitle() }
  }
  return { url: guest.getURL(), title: guest.getTitle() }
}
