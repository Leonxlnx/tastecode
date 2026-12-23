import { describe, expect, it } from 'vitest'
import { TestTransport } from '../lib/test-transport.js'
import { createConnection } from './connection'

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

/** A connection that has never been open, and how often it said to read again. */
function cold(answer: () => unknown) {
  const transport = new TestTransport(answer)
  transport.state = 'connecting'
  const connection = createConnection(transport)
  let resyncs = 0
  connection.onResync(() => (resyncs += 1))
  return { transport, connection, resyncs: () => resyncs }
}

describe('the engine’s connection', () => {
  it('has everything read again when what was asked before the first connection expired', async () => {
    const t = cold(() => {
      throw new Error('The request expired before it could be sent. Try again when connected.')
    })
    await expect(t.connection.request('projects.list', {})).rejects.toThrow('expired')
    t.transport.emitState('open')
    await settle()
    expect(t.resyncs()).toBe(1)
  })

  it('does not read twice when the first connection answers what waited for it', async () => {
    let answer = (_value: unknown) => {}
    const t = cold(() => new Promise((resolve) => (answer = resolve)))
    const asked = t.connection.request('models.hidden', {})
    await settle()
    t.transport.emitState('open')
    answer({ keys: [] })
    await asked
    await settle()
    expect(t.resyncs()).toBe(0)
  })

  it('reads again after a connection that was lost', async () => {
    const t = cold(() => ({ keys: [] }))
    t.transport.emitState('open')
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.resyncs()).toBe(1)
  })
})
