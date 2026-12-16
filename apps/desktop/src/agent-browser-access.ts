import type { IpcMainInvokeEvent, WebContents } from 'electron'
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
  | { kind: 'script'; code: string }
  | { kind: 'isolated'; code: string }
  | { kind: 'capture' }
  | { kind: 'load'; url: string }
  /** A real key press on the page's focused element (Electron's keyCode names). */
  | { kind: 'key'; key: string; modifiers: AgentKeyModifier[] }

export type AgentKeyModifier = 'control' | 'shift' | 'alt' | 'meta'
const KEY_MODIFIERS: readonly string[] = ['control', 'shift', 'alt', 'meta']
/** The named keys an agent may press; any other key is one printable character. */
const NAMED_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Space',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  ...Array.from({ length: 12 }, (_, n) => `F${n + 1}`),
])

/** A key an agent may press: a named key, or one printable character. */
export function isAgentKey(key: unknown): key is string {
  return typeof key === 'string' && (NAMED_KEYS.has(key) || /^[^\p{C}\s]$/u.test(key))
}

/**
 * Pastes would hand the user's clipboard to the agent's page, so no chord with ctrl or meta
 * and V (or shift+Insert, which is not a key here) is pressed.
 */
function isPaste(key: string, modifiers: readonly string[]): boolean {
  return key.toLowerCase() === 'v' && (modifiers.includes('control') || modifiers.includes('meta'))
}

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
  | 'sendInputEvent'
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
  if (kind === 'page' || kind === 'capture') return { kind }
  if (kind === 'script' || kind === 'isolated') {
    const code = act!['code']
    if (typeof code === 'string' && code.length <= MAX_SCRIPT) return { kind, code }
  }
  if (kind === 'load') return { kind, url: browserGuestUrl(act!['url']) }
  if (kind === 'key') {
    const key = act!['key']
    const modifiers = act!['modifiers']
    if (
      isAgentKey(key) &&
      Array.isArray(modifiers) &&
      modifiers.length <= 4 &&
      modifiers.every((modifier) => KEY_MODIFIERS.includes(modifier as string)) &&
      !isPaste(key, modifiers as string[])
    )
      return { kind, key, modifiers: [...new Set(modifiers as AgentKeyModifier[])] }
  }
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
    return runAgentAct(agentGuest(webContentsId, lookup), act)
  })
}

/** Runs one checked act on the agent's page. */
export async function runAgentAct(guest: Guest, act: AgentBrowserAct): Promise<unknown> {
  switch (act.kind) {
    case 'page':
      return { url: guest.getURL(), title: guest.getTitle() }
    case 'script':
      return guest.executeJavaScript(act.code)
    case 'isolated':
      return guest.executeJavaScriptInIsolatedWorld(AGENT_BROWSER_WORLD, [{ code: act.code }])
    case 'capture':
      return (await guest.capturePage()).toDataURL()
    case 'load':
      await guest.loadURL(act.url)
      return { url: guest.getURL(), title: guest.getTitle() }
    case 'key': {
      // A trusted press, so the page's own defaults run (Enter submits a form, Tab moves on).
      // A printable key without ctrl, alt or meta also sends its character; Enter sends a
      // carriage return, which is what submits a form.
      const { key, modifiers } = act
      guest.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
      const plain = !modifiers.some((modifier) => modifier !== 'shift')
      const char = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : key.length === 1 ? key : ''
      if (plain && char) guest.sendInputEvent({ type: 'char', keyCode: char, modifiers })
      guest.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
      return true
    }
  }
}
