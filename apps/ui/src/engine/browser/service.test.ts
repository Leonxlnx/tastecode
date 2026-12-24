import { methods, type BrowserCommand, type MethodName } from '@harness/contracts'
import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: every push it feeds the engine is checked against the
// real protocol first, so these commands are ones the server could send.
import { TestTransport } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { BUSY, createBrowserService, NOT_SHOWN, STOPPED_BY_USER, TOO_LARGE } from './service'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const THREAD = 'thread-1'
const T0 = 1_800_000_000_000

/** A server that takes every `browser.result` and `client.capabilities`, checking each. */
function setup(threads: Record<string, string> = { 'chat-1': THREAD }) {
  const transport = new TestTransport((method: MethodName, params: unknown) => {
    // The server parses what it's sent: a result it would refuse fails the test here.
    methods[method].params.parse(params)
    return {}
  })
  const connection = createConnection(transport)
  const told: HostMessage[] = []
  const announced: string[] = []
  const withdrawn: string[] = []
  const started = new Set<(chat: string, thread: string) => void>()
  const listChanged = new Set<() => void>()
  const service = createBrowserService({
    connection,
    emit: (message) => void told.push(message),
    threadOf: (chat) => threads[chat],
    onThread: (listener) => {
      started.add(listener)
      return () => void started.delete(listener)
    },
    onChats: (listener) => {
      listChanged.add(listener)
      return () => void listChanged.delete(listener)
    },
    announce: (thread) => {
      announced.push(thread)
      return () => void withdrawn.push(thread)
    },
  })
  connection.connect()
  const results = () =>
    transport.requests
      .filter((request) => request.method === 'browser.result')
      // What the server would refuse fails here (the fake's own refusal is swallowed by the
      // engine, as a refused answer is).
      .map((request) => {
        methods['browser.result'].params.parse(request.params)
        return request.params as Record<string, unknown>
      })
  /** The server sends an agent's command. */
  const command = (n: number, fields: Record<string, unknown>, threadId = THREAD) =>
    transport.emit('browser.command', {
      threadId,
      commandId: id(n),
      ...fields,
    } as BrowserCommand)
  const turn = (type: 'turn.started' | 'turn.completed', threadId = THREAD) =>
    transport.emit('thread.event', {
      threadId,
      event:
        type === 'turn.started'
          ? { type, turn: { id: 'turn-2', threadId, status: 'running', createdAt: T0 } }
          : { type, turnId: 'turn-1', status: 'completed' },
    })
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve()
  }
  return {
    transport,
    service,
    told,
    announced,
    withdrawn,
    results,
    command,
    turn,
    settle,
    /** The server's list of chats comes (or changes). */
    list: (chat: string, thread: string) => {
      threads[chat] = thread
      for (const listener of listChanged) listener()
    },
    start: (chat: string, thread: string) => {
      threads[chat] = thread
      for (const listener of started) listener(chat, thread)
    },
  }
}

describe('the agent’s browser in the engine', () => {
  it('says which chat is on screen, by the server’s id, and takes it back', () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    expect(t.announced).toEqual([THREAD])
    // Said again for the same chat: nothing new.
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    expect(t.announced).toEqual([THREAD])
    t.service.handle({ type: 'browser.show', shown: null })
    expect(t.withdrawn).toEqual([THREAD])
  })

  it('announces a chat the window started once the server gives it an id', () => {
    const t = setup({})
    t.service.handle({ type: 'browser.show', shown: 'local-7' })
    expect(t.announced).toEqual([])
    t.start('local-7', 'thread-7')
    expect(t.announced).toEqual(['thread-7'])
    // Another chat starting elsewhere doesn't touch it.
    t.start('local-8', 'thread-8')
    expect(t.announced).toEqual(['thread-7'])
  })

  it('announces a chat put on screen before the server listed it, once it does', () => {
    const t = setup({})
    t.service.handle({ type: 'browser.show', shown: 'chat-9' })
    expect(t.announced).toEqual([])
    t.list('chat-other', 'thread-other')
    expect(t.announced).toEqual([])
    t.list('chat-9', 'thread-9')
    t.list('chat-9', 'thread-9')
    expect(t.announced).toEqual(['thread-9'])
  })

  it('hands a command to the window and takes its answer back to the server', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'click', selector: '#buy' })
    expect(t.told).toEqual([
      {
        type: 'browser.command',
        command: { id: id(1), chat: 'chat-1', action: 'click', selector: '#buy' },
      },
    ])
    t.service.handle({
      type: 'browser.answer',
      answer: { id: id(1), ok: true, url: 'http://127.0.0.1:5173/', title: 'Shop' },
    })
    await t.settle()
    expect(t.results()).toEqual([
      { commandId: id(1), ok: true, url: 'http://127.0.0.1:5173/', title: 'Shop' },
    ])
  })

  it('refuses at once a command for a chat that isn’t on screen', async () => {
    const t = setup()
    t.command(1, { action: 'screenshot' })
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(2, { action: 'screenshot' }, 'thread-other')
    await t.settle()
    expect(t.told).toEqual([])
    expect(t.results()).toEqual([
      { commandId: id(1), ok: false, error: NOT_SHOWN },
      { commandId: id(2), ok: false, error: NOT_SHOWN },
    ])
  })

  it('runs one command at a time', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'read_text' })
    t.command(2, { action: 'read_text' })
    await t.settle()
    expect(t.told).toHaveLength(1)
    expect(t.results()).toEqual([{ commandId: id(2), ok: false, error: BUSY }])
    t.service.handle({
      type: 'browser.answer',
      answer: { id: id(1), ok: true, url: 'https://example.com/', title: '', text: 'Hi' },
    })
    t.command(3, { action: 'read_text' })
    expect(t.told).toHaveLength(2)
  })

  it('checks an address by the address bar’s rule before the window sees it', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'open', url: 'http://example.com/' })
    await t.settle()
    expect(t.told).toEqual([])
    expect(t.results()).toEqual([
      { commandId: id(1), ok: false, error: expect.stringMatching(/Plain HTTP only works/) },
    ])
    // Plain http on localhost keeps localhost as asked (0.0.0.0 still maps to 127.0.0.1).
    t.command(2, { action: 'navigate', url: 'http://localhost:5173/app' })
    expect(t.told).toEqual([
      {
        type: 'browser.command',
        command: {
          id: id(2),
          chat: 'chat-1',
          action: 'navigate',
          url: 'http://localhost:5173/app',
        },
      },
    ])
    t.service.handle({
      type: 'browser.answer',
      answer: { id: id(2), ok: true, url: 'http://localhost:5173/app', title: '' },
    })
    t.command(3, { action: 'navigate', url: 'http://0.0.0.0:5173/app' })
    expect(t.told.at(-1)).toEqual({
      type: 'browser.command',
      command: {
        id: id(3),
        chat: 'chat-1',
        action: 'navigate',
        url: 'http://127.0.0.1:5173/app',
      },
    })
  })

  it('after Stop, refuses the chat’s commands until its turn ends', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'scroll', dx: 0, dy: 400 })
    t.service.handle({ type: 'browser.stop', chat: 'chat-1' })
    // The window's answer, late, goes nowhere.
    t.service.handle({
      type: 'browser.answer',
      answer: { id: id(1), ok: true, url: 'https://example.com/', title: '' },
    })
    t.command(2, { action: 'screenshot' })
    t.turn('turn.completed', 'thread-other')
    t.command(3, { action: 'screenshot' })
    await t.settle()
    expect(t.results()).toEqual([
      { commandId: id(1), ok: false, error: STOPPED_BY_USER },
      { commandId: id(2), ok: false, error: STOPPED_BY_USER },
      { commandId: id(3), ok: false, error: STOPPED_BY_USER },
    ])
    // Its next turn: the agent may use the browser again.
    t.turn('turn.started')
    t.command(4, { action: 'screenshot' })
    expect(t.told.at(-1)).toEqual({
      type: 'browser.command',
      command: { id: id(4), chat: 'chat-1', action: 'screenshot' },
    })
  })

  it('takes back a command the server ended, and one a lost connection ended', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'screenshot' })
    t.transport.emit('browser.commandCancelled', { commandId: id(1) })
    expect(t.told.at(-1)).toEqual({ type: 'browser.ended', id: id(1) })
    t.service.handle({ type: 'browser.answer', answer: { id: id(1), ok: false, error: 'late' } })
    t.command(2, { action: 'screenshot' })
    t.transport.emitState('reconnecting')
    expect(t.told.at(-1)).toEqual({ type: 'browser.ended', id: id(2) })
    await t.settle()
    expect(t.results()).toEqual([])
  })

  it('bounds an answer to what the server takes', async () => {
    const t = setup()
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.command(1, { action: 'read_text' })
    t.service.handle({
      type: 'browser.answer',
      answer: {
        id: id(1),
        ok: true,
        url: `https://example.com/${'a'.repeat(3_000)}`,
        title: 't'.repeat(600),
        text: 'w'.repeat(150_000),
      },
    })
    t.command(2, { action: 'console' })
    t.service.handle({
      type: 'browser.answer',
      answer: {
        id: id(2),
        ok: true,
        url: 'https://example.com/',
        title: '',
        console: Array.from({ length: 250 }, (_, n) => ({
          level: 'log' as const,
          text: `line ${n} ${'x'.repeat(3_000)}`,
          at: T0 + n,
        })),
      },
    })
    t.command(3, { action: 'screenshot' })
    t.service.handle({
      type: 'browser.answer',
      answer: {
        id: id(3),
        ok: true,
        url: 'https://example.com/',
        title: '',
        png: 'A'.repeat(4_000_001),
      },
    })
    t.command(4, { action: 'type', selector: '#q', text: 'x' })
    t.service.handle({ type: 'browser.answer', answer: { id: id(4), ok: false, error: '' } })
    await t.settle()
    const [text, logged, picture, failed] = t.results()
    expect((text!['url'] as string).length).toBe(2_048)
    expect((text!['title'] as string).length).toBe(512)
    expect((text!['text'] as string).length).toBe(100_000)
    const entries = logged!['console'] as { text: string; at: number }[]
    expect(entries).toHaveLength(200)
    expect(entries[0]!.at).toBe(T0 + 50)
    expect(entries[0]!.text.length).toBe(2_000)
    expect(picture).toEqual({ commandId: id(3), ok: false, error: TOO_LARGE })
    expect(failed).toEqual({
      commandId: id(4),
      ok: false,
      error: 'The browser could not run that command.',
    })
  })

  it('hears the chat’s turns only while it is stopped', () => {
    const t = setup()
    const on = vi.spyOn(t.transport, 'on')
    t.service.handle({ type: 'browser.show', shown: 'chat-1' })
    t.service.handle({ type: 'browser.stop', chat: 'chat-1' })
    t.service.handle({ type: 'browser.stop', chat: 'chat-1' })
    expect(on.mock.calls.filter(([channel]) => channel === 'thread.event')).toHaveLength(1)
  })
})
