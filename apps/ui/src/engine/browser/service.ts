/**
 * The agent's browser, between TasteCode's server and the window. The server sends an
 * agent's browser commands (`browser.command`) only to a window that says it shows the
 * agent's chat; this service says so for the chat on screen (`browser.show`), hands each
 * command to the window's Browser (`browser.command`), and takes its answer back to the
 * server (`browser.result`), bounded to what the server accepts.
 *
 * It keeps the classic client's rules (apps/web `App.tsx`, `WorkspacePanel.tsx`): a command
 * for a chat that isn't on screen is refused at once; one runs at a time; after Stop the
 * chat's commands are refused until its turn ends or another starts; a command the server
 * ends (the turn stopped, its time ran out) is taken back from the window. An address is
 * checked by the address bar's own rule before the window sees it.
 */
import type { AgentBrowserAnswer, AgentBrowserCommand, ClientMessage } from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import {
  BROWSER_CONSOLE_MAX,
  BROWSER_PNG_MAX,
  BROWSER_TEXT_MAX,
  browserAddress,
  type BrowserCommand,
  type BrowserResult,
} from '../core/dev-browser'
import type { Connection, Emit } from '../core/types'

export type BrowserClientMessage = Extract<ClientMessage, { type: `browser.${string}` }>

/** The classic client's words, which agents already read. */
export const NOT_SHOWN = `${PRODUCT_NAME} no longer shows this chat.`
export const STOPPED_BY_USER = "The user stopped the agent's use of the browser for this turn."
export const BUSY = 'Another browser command is still running.'
export const TOO_LARGE = 'The screenshot is too large to send.'
const FAILED = 'The browser could not run that command.'

/** The server's command as the window reads it. */
function commandOf(command: BrowserCommand, chat: string, url?: string): AgentBrowserCommand {
  const base = { id: command.commandId, chat }
  switch (command.action) {
    case 'open':
    case 'navigate':
      return { ...base, action: command.action, url: url ?? command.url }
    case 'screenshot':
      return { ...base, action: 'screenshot' }
    case 'click':
      return {
        ...base,
        action: 'click',
        ...(command.ref !== undefined ? { ref: command.ref } : {}),
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
        ...(command.x !== undefined ? { x: command.x } : {}),
        ...(command.y !== undefined ? { y: command.y } : {}),
      }
    case 'type':
      return {
        ...base,
        action: 'type',
        ...(command.ref !== undefined ? { ref: command.ref } : {}),
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
        text: command.text,
      }
    case 'snapshot':
      return { ...base, action: 'snapshot' }
    case 'wait':
      return {
        ...base,
        action: 'wait',
        ...(command.text !== undefined ? { text: command.text } : {}),
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
        ...(command.ref !== undefined ? { ref: command.ref } : {}),
        ...(command.load !== undefined ? { load: command.load } : {}),
        ...(command.timeoutMs !== undefined ? { timeoutMs: command.timeoutMs } : {}),
      }
    case 'press':
      return {
        ...base,
        action: 'press',
        key: command.key,
        ...(command.ref !== undefined ? { ref: command.ref } : {}),
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
      }
    case 'scroll':
      return { ...base, action: 'scroll', dx: command.dx, dy: command.dy }
    case 'read_text':
      return {
        ...base,
        action: 'read_text',
        ...(command.selector !== undefined ? { selector: command.selector } : {}),
      }
    case 'console':
      return {
        ...base,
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
  connection: Connection
  emit: Emit
  /** The server's id for a chat the window names, once the server has it. */
  threadOf: (chat: string) => string | undefined
  /** Told when a chat the window started gets the server's id. */
  onThread: (listener: (chat: string, thread: string) => void) => () => void
  /** Told when the server's list of chats changes (the chat on screen may be in it now). */
  onChats: (listener: () => void) => () => void
  /** Says this window shows a chat, for the server to send its agent's commands here;
      the function returned takes it back. */
  announce: (thread: string) => () => void
}): {
  handle(message: BrowserClientMessage): void
  /** The chat on screen (the window's id) and the server's id for it, once it has one. */
  shown(): { chat: string | null; thread: string | undefined }
} {
  const { connection, emit } = deps
  /** The chat on screen, as the window names it, and the server's id announced for it. */
  let shown: string | null = null
  let announced: { thread: string; withdraw: () => void } | undefined
  /** The command with the window now. */
  let running: { id: string; thread: string } | undefined
  /** Chats whose agent was stopped, until their turn ends. */
  const stopped = new Set<string>()
  let hearingTurns: (() => void) | undefined

  const answer = (result: BrowserResult) =>
    void connection.request('browser.result', result).catch(() => undefined)
  const refuse = (commandId: string, error: string) => answer({ commandId, ok: false, error })

  /** Announces the server's id of the chat on screen, if it has one and it changed. */
  const announceShown = () => {
    const thread = shown === null ? undefined : deps.threadOf(shown)
    if (thread === announced?.thread) return
    announced?.withdraw()
    announced = thread === undefined ? undefined : { thread, withdraw: deps.announce(thread) }
  }

  /** The window's command went without its answer. */
  const takeBack = () => {
    if (!running) return
    const { id } = running
    running = undefined
    emit({ type: 'browser.ended', id })
  }

  // Only while a chat is stopped are its turn's events heard (they come with every streamed
  // word): its next turn, or its turn's end, lets its agent use the browser again.
  const hearTurns = () => {
    if (stopped.size === 0) {
      hearingTurns?.()
      hearingTurns = undefined
      return
    }
    hearingTurns ??= connection.on('thread.event', ({ threadId, event }) => {
      if (event.type !== 'turn.started' && event.type !== 'turn.completed') return
      if (!stopped.delete(threadId)) return
      hearTurns()
    })
  }

  deps.onThread((chat) => {
    if (chat === shown) announceShown()
  })
  // A chat put on screen before the server's list came is announced once the list has it.
  deps.onChats(() => {
    if (shown !== null && !announced) announceShown()
  })

  connection.on('browser.command', (command) => {
    if (!announced || command.threadId !== announced.thread || shown === null)
      return refuse(command.commandId, NOT_SHOWN)
    if (stopped.has(command.threadId)) return refuse(command.commandId, STOPPED_BY_USER)
    if (running) return refuse(command.commandId, BUSY)
    let url: string | undefined
    if (command.action === 'open' || command.action === 'navigate') {
      const address = browserAddress(command.url)
      if (!address.url) return refuse(command.commandId, address.error ?? FAILED)
      url = address.url
    }
    running = { id: command.commandId, thread: command.threadId }
    emit({ type: 'browser.command', command: commandOf(command, shown, url) })
  })

  connection.on('browser.commandCancelled', ({ commandId }) => {
    if (running?.id === commandId) takeBack()
  })

  // A lost connection: the server ended its commands with the socket and won't say so on
  // the next one.
  connection.onState((state) => {
    if (state !== 'open') takeBack()
  })

  return {
    shown: () => ({ chat: shown, thread: announced?.thread }),
    handle(message) {
      switch (message.type) {
        case 'browser.show': {
          shown = message.shown
          announceShown()
          return
        }
        case 'browser.answer': {
          // Late: the server ended it, or Stop was pressed.
          if (running?.id !== message.answer.id) return
          running = undefined
          answer(resultOf(message.answer))
          return
        }
        case 'browser.stop': {
          const thread =
            deps.threadOf(message.chat) ?? (message.chat === shown ? announced?.thread : undefined)
          if (!thread) return
          if (running?.thread === thread) {
            const { id } = running
            running = undefined
            refuse(id, STOPPED_BY_USER)
          }
          stopped.add(thread)
          hearTurns()
          return
        }
      }
    },
  }
}
