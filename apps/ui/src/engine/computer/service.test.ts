import type { ComputerUseState, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { ComputerUseStatus } from '../core/dev-computer'
import { createComputerService } from './service'

const OFF: ComputerUseStatus = { available: true, enabled: false, controlling: [] }
const ON: ComputerUseStatus = { ...OFF, enabled: true }

function setup(resolver: TestRequestResolver, threads: Record<string, string> = {}) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: ComputerUseState[] = []
  let started: ((chat: string, thread: string) => void) | undefined
  const computer = createComputerService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'computer.state') said.push(message.computer)
    },
    threadOf: (chat) => threads[chat],
    onThread: (listener) => {
      started = listener
      return () => {}
    },
  })
  connection.connect()
  return {
    transport,
    computer,
    said,
    last: () => said.at(-1)!,
    started: (chat: string, thread: string) => started?.(chat, thread),
    requests: () => transport.requests.map(({ method, params }) => ({ method, params })),
  }
}

/** Lets the answers and the coalesced word to the window go through. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe('the computer-use half of the engine', () => {
  it('answers a watch at once, then with how computer use stands, and says nothing before', async () => {
    const t = setup(() => OFF)
    await settle()
    expect(t.said).toEqual([])
    t.computer.handle({ type: 'computer.watch' })
    t.computer.handle({ type: 'computer.watch' })
    await Promise.resolve()
    expect(t.said[0]).toEqual({ known: false, available: false, enabled: false, using: [] })
    await settle()
    expect(t.last()).toEqual({ known: true, available: true, enabled: false, using: [] })
    expect(t.requests()).toEqual([{ method: 'computerUse.status', params: {} }])
  })

  it('turns computer use on, busy meanwhile, and says why when it could not', async () => {
    let fail = false
    const t = setup((method) => {
      if (method === 'computerUse.status') return OFF
      if (method === 'computerUse.setEnabled') {
        if (fail) throw new Error('The server is busy')
        return ON
      }
      throw new Error(`unexpected ${method}`)
    })
    t.computer.handle({ type: 'computer.watch' })
    await settle()
    t.computer.handle({ type: 'computer.enable', on: true })
    await Promise.resolve()
    expect(t.last().busy).toBe('enable')
    await settle()
    expect(t.last()).toEqual({ known: true, available: true, enabled: true, using: [] })
    fail = true
    t.computer.handle({ type: 'computer.enable', on: false })
    await settle()
    expect(t.last()).toMatchObject({
      enabled: false,
      failed: { action: 'disable', error: 'The server is busy' },
    })
    expect(t.last().busy).toBeUndefined()
  })

  it("names a chat that uses the computer by the window's id, and stops it by the server's", async () => {
    const t = setup(
      (method) => {
        if (method === 'computerUse.status') return ON
        if (method === 'computerUse.stop') return ON
        throw new Error(`unexpected ${method}`)
      },
      { 'new-chat-1': 'thread-9' },
    )
    t.computer.handle({ type: 'computer.watch' })
    await settle()
    t.transport.emit('computerUse.changed', {
      ...ON,
      controlling: [{ threadId: 'thread-9', since: 5 }],
    })
    await settle()
    // Until the window says which of its chats that is, it's named by the server's id.
    expect(t.last().using).toEqual([{ chat: 'thread-9', since: 5 }])
    t.started('new-chat-1', 'thread-9')
    await settle()
    expect(t.last().using).toEqual([{ chat: 'new-chat-1', since: 5 }])

    t.computer.handle({ type: 'computer.stop', chat: 'new-chat-1' })
    t.computer.handle({ type: 'computer.stopAll' })
    await settle()
    expect(t.requests().slice(-2)).toEqual([
      { method: 'computerUse.stop', params: { threadId: 'thread-9' } },
      { method: 'computerUse.stop', params: {} },
    ])
    expect(t.last().using).toEqual([])
  })
})
