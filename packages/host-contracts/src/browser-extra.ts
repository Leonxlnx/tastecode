/**
 * The agent's browser: TasteCode's server sends an agent's browser commands
 * (`browser.command`) only to a window that says it shows the agent's chat. The engine says
 * which chats this window has open in its tabs, hands each command to the window, and takes the
 * answer back to the server. The window runs it on the Browser pane of the tab showing that chat
 * (apps/ui/src/browse.ts). The desktop host has no part.
 */

/** What the agent asks of the page, as the server's `browser.command` says it. */
export type AgentBrowserAction =
  /** Already checked by the address bar's rule: https, or plain http on this machine. */
  | { action: 'open' | 'navigate'; url: string }
  /** The visible page as a PNG, one image pixel per CSS pixel, at most 1600 wide. */
  | { action: 'screenshot' }
  /** The element a CSS selector names, or the one at a point in CSS pixels. */
  | { action: 'click'; selector?: string; x?: number; y?: number }
  /** Never a password or payment field. */
  | { action: 'type'; selector: string; text: string }
  | { action: 'scroll'; dx: number; dy: number }
  /** The page's visible text, or one element's. */
  | { action: 'read_text'; selector?: string }
  /** The page's console, from this time on (ms since the epoch). */
  | { action: 'console'; since?: number }

/** One command, its id carried back by the answer. */
export type AgentBrowserCommand = { id: string } & AgentBrowserAction

export type AgentBrowserConsoleEntry = {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug'
  text: string
  /** When the page logged it (ms since the epoch). */
  at: number
}

/** The page afterwards, with what was asked for; or why not, in words the agent reads. */
export type AgentBrowserAnswer =
  | {
      id: string
      ok: true
      url: string
      title: string
      text?: string
      /** Base64, no `data:` prefix. */
      png?: string
      console?: AgentBrowserConsoleEntry[]
    }
  | { id: string; ok: false; error: string }

/** Window → engine. */
export type BrowserClientMessage =
  /** The chats open in this window's tabs, each with a Browser of its own an agent may drive.
      Sent when they change, and only by a window whose Browser runs commands. */
  | { type: 'browser.chats'; chats: string[] }
  | { type: 'browser.answer'; answer: AgentBrowserAnswer }

/** Engine → window. */
export type BrowserHostMessage =
  /** Run it on that chat's Browser and answer (`browser.answer`). One at a time. */
  { type: 'browser.command'; chat: string; command: AgentBrowserCommand }
