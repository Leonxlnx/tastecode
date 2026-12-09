/**
 * The agent's browser, between TasteCode's server and the window. The server sends an agent's
 * browser commands (`browser.command`) only to a window that says it shows the agent's chat.
 * This service says so for the chats the window has open in its tabs (`browser.chats`), hands
 * each command to the window (`browser.command`), and takes its answer back to the server
 * (`browser.result`), bounded to what the server accepts. The window runs it on the Browser pane
 * of the tab showing that chat (apps/ui/src/browse.ts, with engine/browser/run.ts).
 *
 * The classic client's rules stay: a command for a chat the window doesn't show is refused at
 * once, one runs at a time, an address is checked by the address bar's own rule before the
 * window sees it, and a command the server ends (the turn stopped, its time ran out, the
 * connection went) gets no late answer.
 */
import type {
  AgentBrowserAnswer,
  AgentBrowserCommand,
  BrowserClientMessage,
} from '@yolren/contracts'
import { browserAddress, type BrowserCommand, type BrowserResult } from '../core/dev'
import type { Connection, Emit } from '../core/types'

/** The server's caps (`@harness/contracts`, checked in the test): kept here so the engine's
    chunk doesn't load the contracts' schemas. */
export const BROWSER_TEXT_MAX = 100_000
export const BROWSER_PNG_MAX = 4_000_000
export const BROWSER_CONSOLE_MAX = 200
/** The server takes this many shown chats from one window. */
export const SHOWN_MAX = 16

export const NOT_SHOWN = 'TasteCode no longer shows this chat.'
export const BUSY = 'Another browser command is still running.'
export const TOO_LARGE = 'The screenshot is too large to send.'
const FAILED = 'The browser could not run that command.'

/** The server's command as the window reads it, its address already checked. */
function commandOf(command: BrowserCommand, url?: string): AgentBrowserCommand {
  const id = command.commandId
  switch (command.action) {
    case 'open':
    case 'navigate':
      return { id, action: command.action, url: url ?? command.url }
    case 'screenshot':
      return { id, action: 'screenshot' }
    case 'click':
      return {
        id,
        action: 'click',
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
        ...(command.x !== undefined ? { x: command.x } : {}),
        ...(command.y !== undefined ? { y: command.y } : {}),
      }
    case 'type':
      return { id, action: 'type', selector: command.selector, text: command.text }
    case 'scroll':
      return { id, action: 'scroll', dx: command.dx, dy: command.dy }
    case 'read_text':
      return {
        id,
        action: 'read_text',
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
      }
    case 'console':
      return {
        id,
        action: 'console',
        ...(command.since !== undefined ? { since: command.since } : {}),
      }
  }
}

/** The window's answer as the server takes it: every field within the server's bounds. */
export function resultOf(answer: AgentBrowserAnswer): BrowserResult {
  if (!answer.ok)
    return { commandId: answer.id, ok: false, error: (answer.error || FAILED).slice(0, 2_000) }
  if (answer.png !== undefined && answer.png.length > BROWSER_PNG_MAX)
    return { commandId: answer.id, ok: false, error: TOO_LARGE }
  return {
    commandId: answer.id,
    ok: true,
    url: answer.url.slice(0, 2_048),
    title: answer.title.slice(0, 512),
    ...(answer.text !== undefined ? { text: answer.text.slice(0, BROWSER_TEXT_MAX) } : {}),
    ...(answer.png !== undefined ? { png: answer.png } : {}),
    ...(answer.console
      ? {
          console: answer.console.slice(-BROWSER_CONSOLE_MAX).map((entry) => ({
            level: entry.level,
            text: entry.text.slice(0, 2_000),
            at: Math.max(0, entry.at),
          })),
        }
      : {}),
  }
}

export function createBrowserService(deps: {
  connection: Pick<Connection, 'request' | 'on' | 'onState'>
  emit: Emit
  /** The server's id for a chat the window names, once the server has it. */
  threadOf: (chat: string) => string | undefined
  /** Told when a chat the window started gets the server's id. */
  onThread: (listener: (chat: string, thread: string) => void) => () => void
  /** Told when the server's list of chats changes (a chat the window has open may be in it). */
  onChats: (listener: () => void) => () => void
  /** Says the window shows a chat, for the server to send its agent's commands here; the
      function returned takes it back. The first call also turns the window's browser tools on. */
  announce: (thread: string) => () => void
}): { handle(message: BrowserClientMessage): void } {
  const { connection, emit } = deps
  /** The chats the window has open, as it names them. */
  let chats: string[] = []
  /** What's announced: by the server's id, the window's id and how to take it back. */
  const announced = new Map<string, { chat: string; withdraw: () => void }>()
  /** The command with the window now. */
  let running: string | undefined

  const answer = (result: BrowserResult) =>
    void connection.request('browser.result', result).catch(() => undefined)
  const refuse = (commandId: string, error: string) => answer({ commandId, ok: false, error })

  /** Announces the server's ids of the chats the window has open, as far as it has them. */
  const update = () => {
    const now = new Map<string, string>()
    for (const chat of chats) {
      const thread = deps.threadOf(chat)
      if (thread && !now.has(thread) && now.size < SHOWN_MAX) now.set(thread, chat)
    }
    for (const [thread, was] of announced) {
      if (now.get(thread) === was.chat) continue
      was.withdraw()
      announced.delete(thread)
    }
    for (const [thread, chat] of now)
      if (!announced.has(thread)) announced.set(thread, { chat, withdraw: deps.announce(thread) })
  }

  deps.onThread((chat) => {
    if (chats.includes(chat)) update()
  })
  deps.onChats(() => {
    if (chats.length > 0) update()
  })

  connection.on('browser.command', (command) => {
    const shown = announced.get(command.threadId)
    if (!shown) return refuse(command.commandId, NOT_SHOWN)
    if (running) return refuse(command.commandId, BUSY)
    let url: string | undefined
    if (command.action === 'open' || command.action === 'navigate') {
      const address = browserAddress(command.url)
      if (!address.url) return refuse(command.commandId, address.error ?? FAILED)
      url = address.url
    }
    running = command.commandId
    emit({ type: 'browser.command', chat: shown.chat, command: commandOf(command, url) })
  })

  // The server ended it (the turn stopped, its time ran out): an answer still to come goes
  // nowhere, and the next command may run.
  connection.on('browser.commandCancelled', ({ commandId }) => {
    if (running === commandId) running = undefined
  })
  // A lost connection: the server ended its commands with the socket.
  connection.onState((state) => {
    if (state !== 'open') running = undefined
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'browser.chats':
          chats = message.chats
          update()
          return
        case 'browser.answer':
          if (running !== message.answer.id) return
          running = undefined
          answer(resultOf(message.answer))
          return
      }
    },
  }
}
