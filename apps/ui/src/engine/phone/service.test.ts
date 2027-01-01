import type { HostMessage, PhoneState } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { PhoneAccessStatus } from '../core/dev-phone'
import { createPhoneService } from './service'

const OFF: PhoneAccessStatus = {
  available: true,
  enabled: false,
  listening: false,
  port: 4317,
  serverName: 'Studio PC',
  addresses: [],
  devices: [],
}

const ON: PhoneAccessStatus = {
  ...OFF,
  enabled: true,
  listening: true,
  addresses: [
    { host: 'studio-pc.local', kind: 'hostname' },
    { host: '192.168.1.20', kind: 'lan' },
  ],
}

const URI = 'tastecode://pair?p=abc'
const T0 = 1_800_000_000_000
const TTL = 600_000

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: PhoneState[] = []
  let clock = T0
  const phone = createPhoneService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'phone.state') said.push(message.phone)
    },
    now: () => clock,
  })
  connection.connect()
  return {
    transport,
    phone,
    said,
    last: () => said.at(-1)!,
    tick: (ms: number) => (clock += ms),
    calls: () => transport.requests.map((request) => request.method),
  }
}

/** Lets the answers and the coalesced word to the window go through. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the phone half of the engine', () => {
  it('answers a watch at once, then with how phone access stands', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await Promise.resolve()
    expect(t.said[0]).toMatchObject({ known: false, available: false, devices: [] })
    await settle()
    expect(t.last()).toMatchObject({
      known: true,
      available: true,
      enabled: true,
      listening: true,
      serverName: 'Studio PC',
      port: 4317,
      addresses: ON.addresses,
      devices: [],
    })
    expect(t.last().pairing).toBeUndefined()
    expect(t.calls()).toEqual(['phone.status'])
  })

  it('says nothing before a watch, and reads only once for two', async () => {
    const t = setup(() => OFF)
    await settle()
    expect(t.said).toEqual([])
    t.phone.handle({ type: 'phone.watch' })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(t.calls()).toEqual(['phone.status'])
    expect(t.last()).toMatchObject({ known: true, enabled: false })
  })

  it('leaves Phone out of a build without it, and keeps it for a server from before the flag', async () => {
    const without = setup(() => ({ ...OFF, available: false }))
    without.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(without.last()).toMatchObject({ known: true, available: false })

    const { available: _gone, ...older } = OFF
    const before = setup(() => older)
    before.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(before.last()).toMatchObject({ known: true, available: true })
  })

  it('says why when phone access cannot be read, and is not known then', async () => {
    const t = setup(() => {
      throw new Error('Request timed out')
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(t.last()).toMatchObject({
      known: false,
      available: false,
      failed: { action: 'read', error: 'Request timed out' },
    })
  })

  it('turns phone access on and off, busy meanwhile', async () => {
    let release!: () => void
    const t = setup(async (method, params) => {
      if (method === 'phone.status') return OFF
      if (method === 'phone.setEnabled') {
        await new Promise<void>((resolve) => (release = resolve))
        return (params as { enabled: boolean }).enabled ? ON : OFF
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.enable', on: true })
    await settle()
    expect(t.last().busy).toEqual({ action: 'enable' })
    release()
    await settle()
    expect(t.last()).toMatchObject({ enabled: true, listening: true, addresses: ON.addresses })
    expect(t.last().busy).toBeUndefined()
    expect(t.transport.requests[1]).toEqual({
      method: 'phone.setEnabled',
      params: { enabled: true },
    })

    t.phone.handle({ type: 'phone.enable', on: false })
    await settle()
    expect(t.last().busy).toEqual({ action: 'disable' })
    release()
    await settle()
    expect(t.last()).toMatchObject({ enabled: false, addresses: [] })
  })

  it('shows why phones cannot connect only while access is on', async () => {
    const t = setup(() => ({
      ...ON,
      listening: false,
      addresses: [],
      error: 'Port 4317 is already in use, so phones cannot connect',
    }))
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(t.last().error).toBe('Port 4317 is already in use, so phones cannot connect')
    t.transport.emit('phone.changed', { ...OFF, error: 'left over' })
    await settle()
    expect(t.last().error).toBeUndefined()
  })

  it('makes the code anew in place when an address comes, and keeps the old one if it cannot', async () => {
    const away = [...ON.addresses, { host: '100.101.2.3', kind: 'tailscale' as const }]
    let made = 0
    let fails = false
    let status: PhoneAccessStatus = ON
    const t = setup((method) => {
      if (method === 'phone.status') return status
      if (method === 'phone.cancelPairing') return (status = ON)
      if (method !== 'phone.startPairing') throw new Error(`unexpected ${method}`)
      if (fails) throw new Error('not now')
      made += 1
      status = { ...status, pairingExpiresAt: T0 + TTL + made }
      return { status, pairing: { uri: `${URI}${made}`, expiresAt: T0 + TTL + made } }
    })
    t.phone.handle({ type: 'phone.watch' })
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    expect(t.last().pairing?.uri).toBe(`${URI}1`)

    const from = t.said.length
    status = { ...status, addresses: away }
    t.transport.emit('phone.changed', status)
    // The new one's end is told before the code is here: the old one stays on screen until then.
    t.transport.emit('phone.changed', { ...status, pairingExpiresAt: T0 + TTL + 2 })
    await settle()
    expect(t.last().pairing?.uri).toBe(`${URI}2`)
    expect(t.last().busy).toBeUndefined()
    expect(t.said.slice(from).every((said) => said.pairing)).toBe(true)
    // The same addresses again make nothing.
    t.transport.emit('phone.changed', status)
    await settle()
    expect(made).toBe(2)

    fails = true
    status = { ...status, addresses: ON.addresses }
    t.transport.emit('phone.changed', status)
    await settle()
    expect(t.last().pairing?.uri).toBe(`${URI}2`)
    expect(t.last().failed).toBeUndefined()

    // A phone that used the old one while the new one was made: no code is left open.
    fails = false
    status = { ...status, addresses: away }
    t.transport.emit('phone.changed', status)
    t.transport.emit('phone.changed', { ...ON, addresses: away })
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.calls().at(-1)).toBe('phone.cancelPairing')
  })

  it('opens a pairing code until a phone pairs, then names the phone', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      if (method === 'phone.startPairing') {
        return {
          status: { ...ON, pairingExpiresAt: T0 + TTL },
          pairing: { uri: URI, expiresAt: T0 + TTL },
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await Promise.resolve()
    await settle()
    expect(t.said.some((state) => state.busy?.action === 'pair')).toBe(true)
    expect(t.last().pairing).toEqual({ uri: URI, expiresAt: T0 + TTL })
    expect(t.last().busy).toBeUndefined()

    t.tick(30_000)
    t.transport.emit('phone.changed', {
      ...ON,
      devices: [
        {
          id: 'd1',
          name: 'Work iPhone',
          pairedAt: T0 + 30_000,
          connected: true,
          path: 'tailscale',
        },
      ],
    })
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.last().paired).toBe('Work iPhone')
    expect(t.last().expired).toBeUndefined()
    expect(t.last().devices).toEqual([
      {
        id: 'd1',
        name: 'Work iPhone',
        pairedAt: T0 + 30_000,
        connected: true,
        path: 'tailscale',
      },
    ])
  })

  it('cancels the code without calling it expired', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      if (method === 'phone.startPairing') {
        return {
          status: { ...ON, pairingExpiresAt: T0 + TTL },
          pairing: { uri: URI, expiresAt: T0 + TTL },
        }
      }
      if (method === 'phone.cancelPairing') {
        // The server's push comes before its answer.
        t.transport.emit('phone.changed', ON)
        return ON
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    expect(t.last().pairing?.uri).toBe(URI)
    t.phone.handle({ type: 'phone.cancel' })
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.last().expired).toBeUndefined()
    expect(t.last().busy).toBeUndefined()
    expect(t.calls()).toEqual(['phone.status', 'phone.startPairing', 'phone.cancelPairing'])
  })

  it('says a code ran out when its time is up, and a new code clears that', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      if (method === 'phone.startPairing') {
        return {
          status: { ...ON, pairingExpiresAt: T0 + TTL },
          pairing: { uri: URI, expiresAt: T0 + TTL },
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    expect(t.last().pairing).toBeDefined()

    t.tick(TTL)
    vi.advanceTimersByTime(TTL)
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.last().expired).toBe(true)
    // The server's own close a moment later changes nothing.
    t.transport.emit('phone.changed', ON)
    await settle()
    expect(t.last().expired).toBe(true)

    t.phone.handle({ type: 'phone.pair' })
    await settle()
    expect(t.last().expired).toBeUndefined()
    expect(t.last().pairing).toBeDefined()
  })

  it('takes the server closing the code at its end as running out', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      if (method === 'phone.startPairing') {
        return {
          status: { ...ON, pairingExpiresAt: T0 + TTL },
          pairing: { uri: URI, expiresAt: T0 + TTL },
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    t.tick(TTL - 500)
    t.transport.emit('phone.changed', ON)
    await settle()
    expect(t.last()).toMatchObject({ expired: true })
    expect(t.last().pairing).toBeUndefined()
  })

  it('drops a code another window replaced, or that went with phone access, without calling it expired', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      if (method === 'phone.startPairing') {
        return {
          status: { ...ON, pairingExpiresAt: T0 + TTL },
          pairing: { uri: URI, expiresAt: T0 + TTL },
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    t.tick(60_000)
    t.transport.emit('phone.changed', { ...ON, pairingExpiresAt: T0 + 60_000 + TTL })
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.last().expired).toBeUndefined()

    t.phone.handle({ type: 'phone.pair' })
    await settle()
    expect(t.last().pairing).toBeDefined()
    t.transport.emit('phone.changed', OFF)
    await settle()
    expect(t.last().pairing).toBeUndefined()
    expect(t.last().expired).toBeUndefined()
    expect(t.last().enabled).toBe(false)
  })

  it('says why a code could not be made, and reads phone access again', async () => {
    let reads = 0
    const t = setup((method) => {
      if (method === 'phone.status') {
        reads += 1
        // Asking for a code turned access on before it failed.
        return reads === 1 ? OFF : { ...ON, addresses: [] }
      }
      if (method === 'phone.startPairing') {
        throw new Error('This computer has no local network or Tailscale address a phone can reach')
      }
      if (method === 'phone.setEnabled') return OFF
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.pair' })
    await settle()
    await settle()
    expect(t.last()).toMatchObject({
      enabled: true,
      failed: {
        action: 'pair',
        error: 'This computer has no local network or Tailscale address a phone can reach',
      },
    })
    expect(t.last().busy).toBeUndefined()
    expect(t.last().pairing).toBeUndefined()
    expect(t.calls()).toEqual(['phone.status', 'phone.startPairing', 'phone.status'])

    // The next ask clears it.
    t.phone.handle({ type: 'phone.enable', on: false })
    await settle()
    expect(t.last().failed).toBeUndefined()
    expect(t.last().enabled).toBe(false)
  })

  it('removes a paired phone, naming it while busy', async () => {
    const paired = {
      ...ON,
      devices: [
        { id: 'd1', name: 'iPhone', pairedAt: 1, lastSeenAt: T0 - 60_000, connected: false },
        {
          id: 'd2',
          name: 'Work iPhone',
          pairedAt: 2,
          connected: true,
          removalNote: 'This pauses its schedules.',
        },
      ],
    }
    let release!: () => void
    const t = setup(async (method, params) => {
      if (method === 'phone.status') return paired
      if (method === 'phone.removeDevice') {
        await new Promise<void>((resolve) => (release = resolve))
        const { deviceId } = params as { deviceId: string }
        return { ...paired, devices: paired.devices.filter((device) => device.id !== deviceId) }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(t.last().devices.map((device) => device.id)).toEqual(['d1', 'd2'])
    expect(t.last().devices[1]?.removalNote).toBe('This pauses its schedules.')
    expect(t.last().devices[0]).toEqual({
      id: 'd1',
      name: 'iPhone',
      pairedAt: 1,
      lastSeenAt: T0 - 60_000,
      connected: false,
    })
    expect(t.last().paired).toBeUndefined()

    t.phone.handle({ type: 'phone.remove', device: 'd1' })
    await settle()
    expect(t.last().busy).toEqual({ action: 'remove', device: 'd1' })
    release()
    await settle()
    expect(t.last().devices.map((device) => device.id)).toEqual(['d2'])
    expect(t.last().busy).toBeUndefined()
    expect(t.transport.requests.at(-1)).toEqual({
      method: 'phone.removeDevice',
      params: { deviceId: 'd1' },
    })
  })

  it('keeps a cleanup warning visible after the phone is gone', async () => {
    const removalWarning = 'Phone removed. Could not confirm that Shell 1 stopped.'
    const t = setup((method) => (method === 'phone.removeDevice' ? { ...ON, removalWarning } : ON))
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.remove', device: 'd1' })
    await settle()
    expect(t.last().devices).toEqual([])
    expect(t.last().failed).toEqual({ action: 'remove', error: removalWarning })
  })

  it('says why a phone could not be removed', async () => {
    const t = setup((method) => {
      if (method === 'phone.status') return ON
      throw new Error('The server went away')
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.phone.handle({ type: 'phone.remove', device: 'd1' })
    await settle()
    expect(t.last().failed).toEqual({
      action: 'remove',
      error: 'The server went away',
      device: 'd1',
    })
  })

  it('follows the server’s pushes: a phone connecting and leaving', async () => {
    const device = { id: 'd1', name: 'iPhone', pairedAt: 1, connected: false }
    const t = setup(() => ({ ...ON, devices: [device] }))
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    t.transport.emit('phone.changed', { ...ON, devices: [{ ...device, connected: true }] })
    await settle()
    expect(t.last().devices[0]?.connected).toBe(true)
    t.transport.emit('phone.changed', {
      ...ON,
      devices: [{ ...device, connected: false, lastSeenAt: T0 }],
    })
    await settle()
    expect(t.last().devices[0]).toMatchObject({ connected: false, lastSeenAt: T0 })
    // Not a new phone: nothing has just paired.
    expect(t.last().paired).toBeUndefined()
  })

  it('reads phone access again after a lost connection', async () => {
    let reads = 0
    const t = setup(() => {
      reads += 1
      return reads === 1 ? OFF : ON
    })
    t.phone.handle({ type: 'phone.watch' })
    await settle()
    expect(t.last().enabled).toBe(false)
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    await settle()
    expect(t.calls()).toEqual(['phone.status', 'phone.status'])
    expect(t.last().enabled).toBe(true)
  })
})
