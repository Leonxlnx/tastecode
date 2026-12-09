/**
 * The agent's browser: the agent of the chat on screen uses the right panel's Browser (it
 * opens a page, clicks, types, scrolls, reads the page's text and console, takes a
 * screenshot) while you watch, and you can stop it for the rest of its turn. TasteCode's
 * server sends the agent's commands; the engine hands each to the window, whose Browser runs
 * it in its page and answers. The desktop host has no part.
 */

/** What the agent asks of the page. */
export type AgentBrowserAction =
  /** Opens a page (`open`) or goes to another (`navigate`); the same to the window. Already
      checked: https, or plain http on this machine. */
  | { action: 'open' | 'navigate'; url: string }
  /** The visible page as a PNG. */
  | { action: 'screenshot' }
  /** Clicks the element a selector names, or the one at a point (CSS pixels of the visible
      page). One or the other. */
  | { action: 'click'; selector?: string; x?: number; y?: number }
  /** Types into the field a selector names. Never a password or payment field. */
  | { action: 'type'; selector: string; text: string }
  | { action: 'scroll'; dx: number; dy: number }
  /** The page's text, or one element's. */
  | { action: 'read_text'; selector?: string }
  /** The page's console, from this time on (ms since the epoch). */
  | { action: 'console'; since?: number }

/** One command from the agent of a chat, for the window's Browser to run. */
export type AgentBrowserCommand = {
  /** The answer carries it back. */
  id: string
  /** The chat whose agent sent it (the window's id for it). */
  chat: string
} & AgentBrowserAction

export type AgentBrowserConsoleEntry = {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug'
  text: string
  /** When the page logged it (ms since the epoch). */
  at: number
}

/** The window's answer to one command: the page it shows afterwards, with what was asked
    for; or why it couldn't, in words the agent reads. */
export type AgentBrowserAnswer =
  | {
      id: string
      ok: true
      url: string
      title: string
      text?: string
      /** Base64, no data: prefix. */
      png?: string
      console?: AgentBrowserConsoleEntry[]
    }
  | { id: string; ok: false; error: string }

/** Window → engine. */
export type AgentBrowserClientMessage =
  /** The chat on screen, whose agent may use this window's Browser; null for none. Sent
      when it changes, and only by a window whose Browser an agent can drive. */
  | { type: 'browser.show'; shown: string | null }
  | { type: 'browser.answer'; answer: AgentBrowserAnswer }
  /** Stop pressed: the agent's command under way ends, and its next ones are refused until
      its turn ends. */
  | { type: 'browser.stop'; chat: string }

/** Engine → window. */
export type AgentBrowserHostMessage =
  /** Run it and answer (`browser.answer`). One at a time: the next comes after the answer. */
  | { type: 'browser.command'; command: AgentBrowserCommand }
  /** The command ended without the window's answer (its turn stopped, its time ran out, the
      chat went off screen): an answer still to come goes nowhere. */
  | { type: 'browser.ended'; id: string }
