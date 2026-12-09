import * as contracts from '@harness/contracts'
import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import { TestTransport } from '../lib/test-transport'
import {
  BROWSER_CONSOLE_MAX,
  BROWSER_PNG_MAX,
  BROWSER_TEXT_MAX,
  BUSY,
  createBrowserService,
  NOT_SHOWN,
  resultOf,
  TOO_LARGE,
} from './service'

const ONE = '00000000-0000-4000-8000-000000000001'
const TWO = '00000000-0000-4000-8000-000000000002'

/** A server, a window and the chats the server knows, by the window's id. */
function setup(known: Record<string, string> = { 'chat-a': 'thread-a', 'chat-b': 'thread-b' }) {
  const transport = new TestTransport(() => ({}))
  const connection = createConnection(transport)
  const told: HostMessage[] = []
  const shown: string[] = []
  const threads = new Map(Object.entries(known))
  const thread = new Set<(chat: string, thread: string) => void>()
  const lists = new Set<() => void>()
  const service = createBrowserService({
    connection,
    emit: (message) => told.push(message),
    threadOf: (chat) => threads.get(chat),
    onThread: (listener) => {
      thread.add(listener)
      return () => void thread.delete(listener)
    },
    onChats: (listener) => {
      lists.add(listener)
      return () => void lists.delete(listener)
    },
    announce: (id) => {
      shown.push(id)
      return () => shown.splice(shown.indexOf(id), 1)
    },
  })
  const results = () =>
    transport.requests.filter((one) => one.method === 'browser.result').map((one) => one.params)
  const started = (chat: string, id: string) => {
    threads.set(chat, id)
    for (const listener of thread) listener(chat, id)
  }
  const listed = (chat: string, id: string) => {
    threads.set(chat, id)
    for (const listener of lists) listener()
  }
  return { transport, service, told, shown, results, started, listed }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('agent browser service', () => {
  // Kept apart so the engine's chunk doesn't load the contracts' schemas; they must agree.
  it("keeps to the server's own caps", () => {
    expect(BROWSER_TEXT_MAX).toBe(contracts.BROWSER_TEXT_MAX)
    expect(BROWSER_PNG_MAX).toBe(contracts.BROWSER_PNG_MAX)
    expect(BROWSER_CONSOLE_MAX).toBe(contracts.BROWSER_CONSOLE_MAX)
  })

  it('announces the chats the window has open, as the server names them', () => {
    const { service, shown, started, listed } = setup({ 'chat-a': 'thread-a' })
    service.handle({ type: 'browser.chats', chats: ['chat-a', 'chat-new', 'chat-listed'] })
    expect(shown).toEqual(['thread-a'])
    // A chat started in this window gets the server's id once its first message goes.
    started('chat-new', 'thread-new')
    // One the server's list brings later.
    listed('chat-listed', 'thread-listed')
    expect(shown).toEqual(['thread-a', 'thread-new', 'thread-listed'])
    // Closing a tab takes its chat back.
    service.handle({ type: 'browser.chats', chats: ['chat-new'] })
    expect(shown).toEqual(['thread-new'])
  })

  it("hands a shown chat's command to the window, and its answer to the server", async () => {
    const { transport, service, told, results } = setup()
    service.handle({ type: 'browser.chats', chats: ['chat-a'] })
    transport.emit('browser.command', {
      threadId: 'thread-a',
      commandId: ONE,
      action: 'open',
      url: 'http://localhost:5173/',
    })
    // The address bar's rule: plain-HTTP localhost goes to 127.0.0.1, where dev servers bind.
    expect(told).toEqual([
      {
        type: 'browser.command',
        chat: 'chat-a',
        command: { id: ONE, action: 'open', url: 'http://127.0.0.1:5173/' },
      },
    ])
    service.handle({
      type: 'browser.answer',
      answer: { id: ONE, ok: true, url: 'http://127.0.0.1:5173/', title: 'App' },
    })
    await settle()
    expect(results()).toEqual([
      { commandId: ONE, ok: true, url: 'http://127.0.0.1:5173/', title: 'App' },
    ])
  })

  it('refuses at once what the window must not run', async () => {
    const { transport, service, told, results } = setup()
    service.handle({ type: 'browser.chats', chats: ['chat-a'] })
    // A chat this window doesn't have open.
    transport.emit('browser.command', {
      threadId: 'thread-b',
      commandId: ONE,
      action: 'screenshot',
    })
    // Plain http off this machine.
    transport.emit('browser.command', {
      threadId: 'thread-a',
      commandId: TWO,
      action: 'navigate',
      url: 'http://example.com/',
    })
    await settle()
    expect(told).toEqual([])
    expect(results()).toEqual([
      { commandId: ONE, ok: false, error: NOT_SHOWN },
      { commandId: TWO, ok: false, error: expect.stringMatching(/localhost/) },
    ])
  })

  it('runs one command at a time, and drops an answer the server no longer waits for', async () => {
    const { transport, service, told, results } = setup()
    service.handle({ type: 'browser.chats', chats: ['chat-a'] })
    transport.emit('browser.command', {
      threadId: 'thread-a',
      commandId: ONE,
      action: 'screenshot',
    })
    transport.emit('browser.command', {
      threadId: 'thread-a',
      commandId: TWO,
      action: 'screenshot',
    })
    await settle()
    expect(told).toHaveLength(1)
    expect(results()).toEqual([{ commandId: TWO, ok: false, error: BUSY }])
    // The turn stopped: the server ended the command, and the window's answer goes nowhere.
    transport.emit('browser.commandCancelled', { commandId: ONE })
    service.handle({ type: 'browser.answer', answer: { id: ONE, ok: false, error: 'late' } })
    await settle()
    expect(results()).toHaveLength(1)
    // The next one may run.
    transport.emit('browser.command', { threadId: 'thread-a', commandId: TWO, action: 'console' })
    expect(told).toHaveLength(2)
    // A lost connection ends it too.
    transport.emitState('reconnecting')
    service.handle({ type: 'browser.answer', answer: { id: TWO, ok: false, error: 'late' } })
    await settle()
    expect(results()).toHaveLength(1)
  })

  it("bounds the window's answer to what the server takes", () => {
    const png = 'A'.repeat(BROWSER_PNG_MAX + 1)
    expect(resultOf({ id: ONE, ok: true, url: 'https://a.dev/', title: 'A', png })).toEqual({
      commandId: ONE,
      ok: false,
      error: TOO_LARGE,
    })
    const console = Array.from({ length: BROWSER_CONSOLE_MAX + 5 }, (_, at) => ({
      level: 'log' as const,
      text: 'x'.repeat(3_000),
      at,
    }))
    const result = resultOf({
      id: ONE,
      ok: true,
      url: `https://a.dev/${'p'.repeat(3_000)}`,
      title: 't'.repeat(600),
      text: 'w'.repeat(BROWSER_TEXT_MAX + 1),
      console,
    })
    expect(() => contracts.BrowserResultSchema.parse(result)).not.toThrow()
    expect(result.ok && result.console?.[0]?.at).toBe(5)
  })
})
