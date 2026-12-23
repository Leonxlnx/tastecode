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
export type AgentBrowserAct =
  | { kind: 'page' }
  /** The page after a click: once a navigation the click started has committed. */
  | { kind: 'settled' }
  | { kind: 'script'; code: string }
  | { kind: 'isolated'; code: string }
  | { kind: 'capture' }
  | { kind: 'load'; url: string }

export const NOT_AGENT_TAB = 'Not an agent browser tab'
const MAX_SCRIPT = 40_000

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

export function parseAgentAct(value: unknown): AgentBrowserAct {
  const act = value as Partial<Record<string, unknown>> | null
  const kind = typeof act === 'object' && act !== null ? act['kind'] : undefined
  if (kind === 'page' || kind === 'settled' || kind === 'capture') return { kind }
  if (kind === 'script' || kind === 'isolated') {
    const code = act!['code']
    if (typeof code === 'string' && code.length <= MAX_SCRIPT) return { kind, code }
  }
  if (kind === 'load') return { kind, url: browserGuestUrl(act!['url']) }
  throw new Error('Invalid agent browser request')
}

/** The part of Electron's ipcMain the handlers below use. */
export type AgentBrowserIpc = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Electron's own listener type
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void
}

/**
 * The window's three calls for the in-app browser tab an agent drives. Only a tab in the agent's
 * own session can be driven: a tab in the user's session, the app's window or a pop-up window is
 * refused, so an agent never acts with the user's sign-ins. `lookup` is webContents.fromId.
 */
export function handleAgentBrowserIpc(
  ipc: AgentBrowserIpc,
  requireOwnRenderer: (contents: WebContents) => void,
  lookup: (id: number) => Guest | undefined,
): void {
  ipc.handle('harness:agentBrowserGuest', (event, webContentsId: unknown, driven: unknown) => {
    requireOwnRenderer(event.sender)
    if (!Number.isSafeInteger(webContentsId) || typeof driven !== 'boolean')
      throw new Error('Invalid agent browser guest')
    // Letting go of a tab is always allowed (it may already be gone).
    if (driven) agentGuest(webContentsId, lookup)
    setAgentDrivenGuest(webContentsId as number, driven)
  })

  // Every read or action of an agent's command on its page runs here, after the session check.
  ipc.handle(
    'harness:agentBrowserIsolated',
    async (event, webContentsId: unknown, code: unknown) => {
      requireOwnRenderer(event.sender)
      const act = parseAgentAct({ kind: 'isolated', code })
      return runAgentAct(agentGuest(webContentsId, lookup), act)
    },
  )
  ipc.handle('harness:agentBrowserAct', async (event, webContentsId: unknown, value: unknown) => {
    requireOwnRenderer(event.sender)
    const act = parseAgentAct(value)
    const guest = agentGuest(webContentsId, lookup)
    if (act.kind !== 'load') return runAgentAct(guest, act)
    // A page that does not load is the page's failure, not the app's: a warning, as the
    // Browser's other page events are, and an answer the window turns back into the rejection
    // the agent's command reports (agent-browser-answer.ts).
    try {
      return await runAgentAct(guest, act)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[browser] an agent's page did not load: ${message}`)
      return agentLoadFailed(message)
    }
  })
}

/** The boxes the page showed since the last answer, if any. */
function dialogsOf(guest: Guest): { dialogs?: AgentDialog[] } {
  const dialogs = takeAgentDialogs(guest)
  return dialogs.length ? { dialogs } : {}
}

/** Runs one checked act on the agent's page. */
export async function runAgentAct(guest: Guest, act: AgentBrowserAct): Promise<unknown> {
  switch (act.kind) {
    case 'page':
      return { url: guest.getURL(), title: guest.getTitle(), ...dialogsOf(guest) }
    case 'settled':
      return { ...(await settledPage(guest)), ...dialogsOf(guest) }
    case 'script':
      return guest.executeJavaScript(act.code)
    case 'isolated':
      return guest.executeJavaScriptInIsolatedWorld(AGENT_BROWSER_WORLD, [{ code: act.code }])
    case 'capture':
      return (await guest.capturePage()).toDataURL()
    case 'load':
      await guest.loadURL(act.url)
      return { url: guest.getURL(), title: guest.getTitle() }
  }
}

/** How long a click has to start a navigation before its page counts as staying. */
export const SETTLE_START_MS = 400
/** How long a navigation a click started may take to commit; after it, the address is unknown. */
export const SETTLE_MAX_MS = 10_000

type Settling = Pick<Guest, 'getURL' | 'getTitle' | 'isLoading' | 'on' | 'removeListener'>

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
): Promise<{ url: string; title: string }> {
  const on = guest.on.bind(guest) as (name: string, listener: (...args: any[]) => void) => unknown
  const off = guest.removeListener.bind(guest) as (
    name: string,
    listener: (...args: any[]) => void,
  ) => unknown
  const wait = (names: string[], ms: number, accept: (...args: any[]) => boolean = () => true) =>
    new Promise<boolean>((resolve) => {
      const listener = (...args: any[]) => {
        if (accept(...args)) done(true)
      }
      const timer = setTimeout(() => done(false), ms)
      const done = (happened: boolean) => {
        clearTimeout(timer)
        for (const name of names) off(name, listener)
        resolve(happened)
      }
      for (const name of names) on(name, listener)
    })
  // Electron: did-start-navigation(event, url, isInPlace, isMainFrame).
  const started =
    guest.isLoading() ||
    (await wait(
      ['did-start-navigation'],
      startMs,
      (_event, _url, isInPlace, isMainFrame) => isMainFrame === true && isInPlace !== true,
    ))
  if (started && guest.isLoading()) {
    const ended = await wait(['did-navigate', 'did-fail-load', 'did-stop-loading'], maxMs)
    if (!ended) return { url: '', title: guest.getTitle() }
  }
  return { url: guest.getURL(), title: guest.getTitle() }
}
