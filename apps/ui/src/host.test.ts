// @vitest-environment happy-dom
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The engine itself would dial the server: here it only records what it's sent.
const engine = {
  sent: [] as ClientMessage[],
  listeners: new Set<(message: HostMessage) => void>(),
}
vi.mock('./engine', () => ({
  engineEnabled: () => true,
  startEngine: () => ({
    handles: (message: ClientMessage) =>
      message.type.startsWith('chat.') || message.type.startsWith('agents.'),
    send: (message: ClientMessage) => void engine.sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      engine.listeners.add(listener)
      return () => void engine.listeners.delete(listener)
    },
  }),
}))

type Port = {
  posted: ClientMessage[]
  closed: boolean
  onmessage: ((event: { data: HostMessage }) => void) | null
  postMessage(message: ClientMessage): void
  close(): void
}
const port = (): Port => ({
  posted: [],
  closed: false,
  onmessage: null,
  postMessage(message) {
    this.posted.push(message)
  },
  close() {
    this.closed = true
  },
})

/** Hands the page a port, as the preload does. */
function give(to?: Port) {
  const event = new MessageEvent('message', { data: 'yolren:host-port' })
  Object.defineProperty(event, 'source', { value: window })
  Object.defineProperty(event, 'ports', { value: to ? [to] : [] })
  window.dispatchEvent(event)
}

/** What an earlier copy of the module put on the window: taken off before the next one loads,
    or every copy would take the next test's port for its own. */
const listening: [string, EventListenerOrEventListenerObject][] = []
const listen = window.addEventListener.bind(window)
window.addEventListener = ((
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => {
  listening.push([type, listener])
  listen(type, listener, options)
}) as typeof window.addEventListener

async function load(connect = () => {}) {
  vi.resetModules()
  for (const [type, listener] of listening.splice(0)) window.removeEventListener(type, listener)
  engine.sent.length = 0
  engine.listeners.clear()
  Object.assign(window, { yolren: { connect } })
  return (await import('./host')).host
}

describe('host', () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, 'yolren')
  })

  it('sends chat and agents messages to the engine and the rest to the host', async () => {
    const host = await load()
    const first = port()
    host.send({ type: 'chat.watch' })
    host.send({ type: 'fs.list', id: 'a', path: '/x', root: '/' })
    give(first)
    host.send({ type: 'agents.watch' })
    host.send({ type: 'pty.input', id: 't', data: 'ls' })
    expect(engine.sent.map((message) => message.type)).toEqual(['chat.watch', 'agents.watch'])
    expect(first.posted.map((message) => message.type)).toEqual(['fs.list', 'pty.input'])
    expect(host.engine).toBe(true)
    expect(host.available).toBe(true)
  })

  it('hears the engine, and not the host, for the engine’s families', async () => {
    const host = await load()
    const first = port()
    give(first)
    const heard: HostMessage[] = []
    host.on((message) => heard.push(message))
    first.onmessage?.({ data: { type: 'chat.list', chats: [] } })
    first.onmessage?.({ data: { type: 'agents.state', agents: [] } })
    first.onmessage?.({ data: { type: 'pty.data', id: 't', data: 'x' } })
    for (const listener of engine.listeners) listener({ type: 'chat.list', chats: [] })
    expect(heard.map((message) => message.type)).toEqual(['pty.data', 'chat.list'])
  })

  it('ends open terminals and asks unanswered reads again on a new port', async () => {
    const host = await load()
    const first = port()
    give(first)
    const heard: HostMessage[] = []
    host.on((message) => heard.push(message))
    host.send({ type: 'pty.open', id: 'term-1', cols: 80, rows: 24 })
    host.send({ type: 'pty.open', id: 'term-2', cols: 80, rows: 24 })
    host.send({ type: 'pty.close', id: 'term-2' })
    host.send({ type: 'fs.list', id: 'ask-1', path: '/a', root: '/' })
    host.send({ type: 'fs.read', id: 'ask-2', path: '/b', root: '/' })
    host.send({ type: 'mcp.list', cwd: '/p' })
    host.send({ type: 'fs.write', id: 'ask-3', path: '/c', root: '/', text: 'x' })
    host.send({ type: 'sim.watch', udid: 'sim-1' })
    // One of the reads is answered before the host goes.
    first.onmessage?.({ data: { type: 'fs.entries', id: 'ask-1', path: '/a', entries: [] } })

    const second = port()
    give(second)
    expect(first.closed).toBe(true)
    expect(heard.filter((message) => message.type === 'pty.exit')).toEqual([
      { type: 'pty.exit', id: 'term-1', code: -1 },
    ])
    // The watch and the reads still unanswered, and never the write.
    expect(second.posted).toEqual([
      { type: 'sim.watch', udid: 'sim-1' },
      { type: 'fs.read', id: 'ask-2', path: '/b', root: '/' },
      { type: 'mcp.list', cwd: '/p' },
    ])
    // It is told that it failed: the file would say "saving" for good.
    expect(heard).toContainEqual({
      type: 'fs.done',
      id: 'ask-3',
      ok: false,
      error: 'Files and Git started over. Try again.',
    })
  })

  it('tells a write that it failed when the host stays down', async () => {
    const host = await load()
    give(port())
    const heard: HostMessage[] = []
    host.on((message) => heard.push(message))
    host.send({ type: 'fs.write', id: 'ask-1', path: '/a', root: '/', text: 'x' })
    give()
    host.send({ type: 'fs.rename', id: 'ask-2', from: '/a', to: '/b', root: '/' })
    expect(heard).toEqual([
      expect.objectContaining({ type: 'fs.done', id: 'ask-1', ok: false }),
      expect.objectContaining({ type: 'fs.done', id: 'ask-2', ok: false }),
    ])
  })

  it('does not ask a read again that two hosts have ended over', async () => {
    const host = await load()
    const heard: HostMessage[] = []
    host.on((message) => heard.push(message))
    give(port())
    host.send({ type: 'git.status', id: 'ask-1', path: '/a' })
    const second = port()
    give(second)
    expect(second.posted.map((message) => message.type)).toEqual(['git.status'])
    host.send({ type: 'fs.list', id: 'ask-2', path: '/b', root: '/' })
    const third = port()
    give(third)
    expect(third.posted).toEqual([{ type: 'fs.list', id: 'ask-2', path: '/b', root: '/' }])
    expect(heard).toEqual([expect.objectContaining({ type: 'git.changes', git: 'failed' })])
  })

  it('ends terminals and reads when the host stays down, and tries it for a new terminal', async () => {
    const connect = vi.fn()
    const host = await load(connect)
    connect.mockClear()
    const first = port()
    give(first)
    const heard: HostMessage[] = []
    host.on((message) => heard.push(message))
    host.send({ type: 'pty.open', id: 'term-1', cols: 80, rows: 24 })
    host.send({ type: 'fs.list', id: 'ask-1', path: '/a', root: '/' })
    host.send({ type: 'fs.read', id: 'ask-2', path: '/b', root: '/' })
    give()
    expect(first.closed).toBe(true)
    host.send({ type: 'git.status', id: 'ask-3', path: '/a' })
    expect(heard).toEqual([
      { type: 'pty.exit', id: 'term-1', code: -1 },
      expect.objectContaining({ type: 'fs.entries', id: 'ask-1', error: expect.any(String) }),
      expect.objectContaining({ type: 'git.changes', id: 'ask-3', git: 'failed' }),
    ])
    expect(connect).not.toHaveBeenCalled()

    host.send({ type: 'pty.open', id: 'term-2', cols: 80, rows: 24 })
    expect(connect).toHaveBeenCalledOnce()
    const second = port()
    give(second)
    // A file's answer cannot say that it failed, so it is read now.
    expect(second.posted).toEqual([
      { type: 'fs.read', id: 'ask-2', path: '/b', root: '/' },
      { type: 'pty.open', id: 'term-2', cols: 80, rows: 24 },
    ])
  })
})
