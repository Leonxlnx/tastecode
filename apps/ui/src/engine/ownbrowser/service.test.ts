import type { HostMessage, OwnBrowserState } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { createOwnBrowserService } from './service'

const OFF = { ways: [{ id: 'chrome', on: false, state: 'off' as const }] }
const ON = { ways: [{ id: 'chrome', on: true, state: 'connected' as const }] }

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: OwnBrowserState[] = []
  const service = createOwnBrowserService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'ownBrowser.state') said.push(message.ownBrowser)
    },
  })
  connection.connect()
  return { transport, service, said }
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

describe('the ways into your own browser', () => {
  it('says nothing until asked, then how they stand, and every change', async () => {
    const t = setup(() => OFF)
    t.transport.emit('ownBrowser.changed', ON)
    await settle()
    expect(t.said).toEqual([])
    t.service.handle({ type: 'ownBrowser.watch' })
    await settle()
    expect(t.said.at(-1)).toEqual(OFF)
    t.transport.emit('ownBrowser.changed', ON)
    expect(t.said.at(-1)).toEqual(ON)
  })

  it('looks again each time it is asked: a part may have been added in the browser', async () => {
    const t = setup(() => OFF)
    t.service.handle({ type: 'ownBrowser.watch' })
    t.service.handle({ type: 'ownBrowser.watch' })
    await settle()
    expect(t.transport.requests.filter((one) => one.method === 'ownBrowser.status')).toHaveLength(2)
  })

  it('connects one, and says why when it could not', async () => {
    let refuse = false
    const t = setup((method) => {
      if (method !== 'ownBrowser.set') return OFF
      if (refuse) throw new Error('Only on its computer.')
      return ON
    })
    t.service.handle({ type: 'ownBrowser.watch' })
    t.service.handle({ type: 'ownBrowser.set', id: 'chrome', on: true })
    await settle()
    expect(t.transport.requests.at(-1)?.params).toEqual({ id: 'chrome', on: true })
    expect(t.said.at(-1)).toEqual(ON)
    refuse = true
    t.service.handle({ type: 'ownBrowser.set', id: 'chrome', on: false })
    await settle()
    expect(t.said.at(-1)).toEqual({
      ...ON,
      failed: { id: 'chrome', error: 'Only on its computer.' },
    })
  })

  it('has none where the server does not know them', async () => {
    const t = setup(() => {
      throw new Error('unknown method')
    })
    t.service.handle({ type: 'ownBrowser.watch' })
    await settle()
    expect(t.said).toEqual([])
  })
})
