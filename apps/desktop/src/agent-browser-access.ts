import type { WebContents } from 'electron'
import { browserGuestUrl, isAgentSessionGuest } from './embedded-browser.js'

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
  throw new Error('Invalid agent browser request')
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
  }
}
