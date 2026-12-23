import type { SimulatorState } from '@harness/contracts'
import type { DevicesState, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: every answer and push is checked against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { createDevicesService, NO_CHAT } from './service'

const PIXEL = {
  id: 'Pixel_8_API_35',
  name: 'Pixel 8',
  platform: 'android' as const,
  version: '15',
  booted: false,
  physical: false,
}

const OFF: SimulatorState = {
  enabled: false,
  agentAccessEnabled: false,
  onboardingCompleted: false,
  hostStatus: 'disabled',
  platforms: [
    { platform: 'ios', available: false, reason: 'The iOS Simulator needs a Mac with Xcode.' },
    { platform: 'android', available: true },
  ],
  hubInstalled: false,
  agentDeviceInstalled: false,
  devices: [],
  sessions: [],
  hubBasePath: '/api/device-hub',
  revision: 1,
}
const ON: SimulatorState = {
  ...OFF,
  enabled: true,
  onboardingCompleted: true,
  hostStatus: 'ready',
  devices: [PIXEL],
  revision: 2,
}

function setup(
  answer: (method: string, params: unknown) => unknown,
  shown = { chat: 'chat-1' as string | null, thread: 'thread-1' as string | undefined },
) {
  const transport = new TestTransport((method, params) => answer(method, params))
  const connection = createConnection(transport)
  const said: DevicesState[] = []
  const opened: HostMessage[] = []
  const devices = createDevicesService({
    connection,
    emit: (message) => {
      if (message.type === 'devices.state') said.push(message.devices)
      else opened.push(message)
    },
    shown: () => shown,
  })
  connection.connect()
  return {
    transport,
    devices,
    said,
    opened,
    last: () => said.at(-1)!,
    calls: () => transport.requests.map((request) => [request.method, request.params]),
  }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('the devices half of the engine', () => {
  it('answers a watch at once, then with the server’s devices, looking for new ones', async () => {
    const t = setup((method) =>
      method === 'simulator.state' || method === 'simulator.list' ? ON : {},
    )
    t.devices.handle({ type: 'devices.watch' })
    await Promise.resolve()
    expect(t.said[0]).toMatchObject({ known: false, devices: [] })
    await settle()
    expect(t.last()).toEqual({
      known: true,
      available: true,
      on: true,
      agents: false,
      platforms: OFF.platforms,
      devices: [
        {
          id: PIXEL.id,
          name: 'Pixel 8',
          platform: 'android',
          version: '15',
          running: false,
          physical: false,
        },
      ],
    })
    expect(t.calls().map(([method]) => method)).toEqual(['simulator.state', 'simulator.list'])
  })

  it('reads devices that are off without starting the server’s hub', async () => {
    const t = setup(() => OFF)
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, available: true, on: false, devices: [] })
    expect(t.calls().map(([method]) => method)).toEqual(['simulator.state'])
  })

  it('says a server without devices has none, once', async () => {
    const t = setup(() => {
      throw new Error('unknown method simulator.state')
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    expect(t.last()).toEqual({
      known: true,
      available: false,
      on: false,
      agents: false,
      platforms: [],
      devices: [],
    })
  })

  it('turns devices on, starts one for the chat on screen, and shuts it down', async () => {
    let state = OFF
    const t = setup((method, params) => {
      if (method === 'simulator.configure') state = { ...ON, devices: [] }
      if (method === 'simulator.list') state = ON
      if (method === 'simulator.open') {
        state = { ...ON, devices: [{ ...PIXEL, booted: true }] }
        return {
          session: {
            threadId: (params as { threadId: string }).threadId,
            deviceId: PIXEL.id,
            platform: 'android',
            openedAt: 1,
            openedBy: 'user',
          },
          device: { ...PIXEL, booted: true },
        }
      }
      if (method === 'simulator.shutdown') {
        state = ON
        return {}
      }
      return state
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.setup' })
    await Promise.resolve()
    expect(t.last().busy).toEqual(['setup'])
    await settle()
    expect(t.last()).toMatchObject({ on: true, devices: [{ id: PIXEL.id, running: false }] })
    expect(t.last().busy).toBeUndefined()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    await Promise.resolve()
    expect(t.last().devices[0]).toMatchObject({ id: PIXEL.id, doing: 'start' })
    await settle()
    expect(t.last()).toMatchObject({ devices: [{ id: PIXEL.id, running: true }] })
    t.devices.handle({ type: 'devices.stop', device: PIXEL.id })
    await settle()
    expect(t.last()).toMatchObject({ devices: [{ id: PIXEL.id, running: false }] })
    expect(t.calls()).toContainEqual([
      'simulator.configure',
      { enabled: true, onboardingCompleted: true },
    ])
    expect(t.calls()).toContainEqual([
      'simulator.open',
      { threadId: 'thread-1', deviceId: PIXEL.id, platform: 'android' },
    ])
    expect(t.calls()).toContainEqual(['simulator.shutdown', { deviceId: PIXEL.id }])
  })

  it('lets agents use the devices, and stops letting them', async () => {
    let state = ON
    const t = setup((method, params) => {
      if (method === 'simulator.configure')
        state = {
          ...state,
          agentAccessEnabled: (params as { agentAccessEnabled: boolean }).agentAccessEnabled,
        }
      return state
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    expect(t.last().agents).toBe(false)
    t.devices.handle({ type: 'devices.agents', on: true })
    await settle()
    expect(t.last().agents).toBe(true)
    t.devices.handle({ type: 'devices.agents', on: false })
    await settle()
    expect(t.last().agents).toBe(false)
    expect(t.calls().filter(([method]) => method === 'simulator.configure')).toEqual([
      ['simulator.configure', { agentAccessEnabled: true }],
      ['simulator.configure', { agentAccessEnabled: false }],
    ])
  })

  it('starts a device for the panel itself when no chat is on screen', async () => {
    const t = setup(
      (method) =>
        method === 'simulator.open'
          ? {
              session: {
                threadId: NO_CHAT,
                deviceId: PIXEL.id,
                platform: 'android',
                openedAt: 1,
                openedBy: 'user',
              },
              device: PIXEL,
            }
          : ON,
      { chat: null, thread: undefined },
    )
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    await settle()
    expect(t.calls().filter(([method]) => method === 'simulator.open')).toEqual([
      ['simulator.open', { threadId: NO_CHAT, deviceId: PIXEL.id, platform: 'android' }],
    ])
  })

  it('says what didn’t happen, in the server’s words', async () => {
    const t = setup((method) => {
      if (method === 'simulator.open') throw new Error('The emulator did not boot within 120 s.')
      return ON
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    await settle()
    const error = 'The emulator did not boot within 120 s.'
    expect(t.last().devices[0]).toMatchObject({ failed: error })
    // The tool comes up again and looks for new devices: what it said stays.
    t.devices.handle({ type: 'devices.refresh' })
    await settle()
    expect(t.last().devices[0]).toMatchObject({ failed: error })
    expect(t.last().failed).toBeUndefined()
  })

  it('says it no longer once the device is where it was asked to be', async () => {
    const error = 'It took too long.'
    let state = ON
    const t = setup((method) => {
      if (method === 'simulator.open' || method === 'simulator.shutdown') throw new Error(error)
      return state
    })
    const hears = async (devices: SimulatorState['devices'], more?: Partial<SimulatorState>) => {
      state = { ...ON, devices, revision: state.revision + 1, ...more }
      t.transport.emit('simulator.changed', state)
      await settle()
      return t.last().devices
    }
    const running = { ...PIXEL, id: 'emulator-5554', booted: true }
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    await settle()
    expect((await hears([PIXEL]))[0]).toMatchObject({ failed: error })
    // It came up a little later, under its serial, and is off again.
    expect((await hears([running]))[0]).not.toHaveProperty('failed')
    expect((await hears([PIXEL]))[0]).not.toHaveProperty('failed')

    await hears([running])
    t.devices.handle({ type: 'devices.stop', device: running.id })
    await settle()
    expect((await hears([running]))[0]).toMatchObject({ failed: error })
    // Not listed as the devices could not be read: it may still run.
    await hears([], { incompletePlatforms: ['android'] })
    expect((await hears([running]))[0]).toMatchObject({ failed: error })
    await hears([PIXEL])
    expect((await hears([running]))[0]).not.toHaveProperty('failed')
  })

  it('goes on saying a device starts while the devices are read, and starts it once', async () => {
    let up = () => {}
    const booting = new Promise<void>((resolve) => (up = resolve))
    const t = setup((method) => {
      if (method !== 'simulator.open') return ON
      return booting.then(() => ({
        session: {
          threadId: 'thread-1',
          deviceId: PIXEL.id,
          platform: 'android',
          openedAt: 1,
          openedBy: 'user',
        },
        device: PIXEL,
      }))
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    t.devices.handle({ type: 'devices.refresh' })
    await settle()
    expect(t.last().busy).toBeUndefined()
    expect(t.last().devices[0]).toMatchObject({ doing: 'start' })
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    await settle()
    expect(t.calls().filter(([method]) => method === 'simulator.open')).toHaveLength(1)
    up()
    await settle()
    expect(t.last().devices[0]).not.toHaveProperty('doing')
  })

  it('goes on saying an emulator starts once the server lists it by its serial', async () => {
    let up = () => {}
    const booting = new Promise<void>((resolve) => (up = resolve))
    const running = { ...PIXEL, id: 'emulator-5554', booted: true }
    let state = ON
    const t = setup((method) => {
      if (method !== 'simulator.open') return state
      return booting.then(() => ({
        session: {
          threadId: 'thread-1',
          deviceId: running.id,
          platform: 'android',
          openedAt: 1,
          openedBy: 'user',
        },
        device: running,
      }))
    })
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.devices.handle({ type: 'devices.start', device: PIXEL.id })
    state = { ...ON, devices: [running], revision: 3 }
    t.transport.emit('simulator.changed', state)
    await settle()
    expect(t.last().devices).toEqual([
      expect.objectContaining({ id: running.id, running: true, doing: 'start' }),
    ])
    up()
    await settle()
    expect(t.last().devices[0]).not.toHaveProperty('doing')
  })

  it('follows the server’s pushes, and brings up a device the chat’s agent opened', async () => {
    const t = setup(() => ON)
    t.devices.handle({ type: 'devices.watch' })
    await settle()
    t.transport.emit('simulator.changed', {
      ...ON,
      devices: [{ ...PIXEL, booted: true }],
      sessions: [
        {
          threadId: 'thread-1',
          deviceId: PIXEL.id,
          platform: 'android',
          openedAt: 1,
          openedBy: 'agent',
        },
      ],
      revision: 3,
    })
    await settle()
    expect(t.last().devices).toEqual([
      expect.objectContaining({ id: PIXEL.id, running: true, agent: true }),
    ])
    const opened = { deviceId: PIXEL.id, platform: 'android' as const, name: 'Pixel 8' }
    t.transport.emit('simulator.opened', { ...opened, threadId: 'thread-1', openedBy: 'agent' })
    t.transport.emit('simulator.opened', { ...opened, threadId: 'thread-1', openedBy: 'user' })
    t.transport.emit('simulator.opened', { ...opened, threadId: 'thread-other', openedBy: 'agent' })
    expect(t.opened).toEqual([{ type: 'devices.opened', device: PIXEL.id, chat: 'chat-1' }])
  })
})
