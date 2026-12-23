import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SimulatorDevice } from '@harness/contracts'
import { LocalSimulatorHost } from './host.js'
import { SimulatorService } from './service.js'

const PIXEL: SimulatorDevice = {
  id: 'Pixel_8',
  name: 'Pixel 8',
  platform: 'android',
  version: '15',
  booted: false,
  physical: false,
}
const TABLET: SimulatorDevice = { ...PIXEL, id: 'Tablet', name: 'Tablet' }
const PHONE: SimulatorDevice = {
  ...PIXEL,
  id: 'R5CT1',
  name: 'SM-S911B',
  booted: true,
  physical: true,
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** The devices of one computer, which the host starts and shuts down without a real one. */
async function setup(devices: SimulatorDevice[]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tastecode-sim-chats-'))
  const host = new LocalSimulatorHost(root)
  let listed = devices
  const power = (id: string, booted: boolean) => {
    listed = listed.map((device) => (device.id === id ? { ...device, booted } : device))
  }
  const ready = {
    origin: 'http://127.0.0.1:49999',
    helpers: { serveSimAxSettings: null, serveSimCli: null },
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
  }
  vi.spyOn(host, 'summary').mockResolvedValue({
    platforms: [{ platform: 'android', available: true }],
    hubInstalled: true,
    agentDeviceInstalled: true,
    tools: {
      hub: { requiredVersion: '1', installedVersions: ['1'], runningVersion: '1' },
      agent: { requiredVersion: '1', installedVersions: ['1'], runningVersion: '1' },
    },
  })
  vi.spyOn(host, 'ensureReady').mockResolvedValue({ ...ready, agentDevice: null })
  vi.spyOn(host, 'ensureAgentReady').mockResolvedValue({
    ...ready,
    agentDevice: {
      baseUrl: 'http://127.0.0.1:49998',
      token: 'token',
      entryPath: path.join(root, 'agent-device.mjs'),
    },
  })
  const list = vi.spyOn(host, 'listDevices').mockImplementation(async () => ({ devices: listed }))
  vi.spyOn(host, 'attachDevice').mockResolvedValue(undefined)
  vi.spyOn(host, 'releaseAgentSession').mockResolvedValue(undefined)
  vi.spyOn(host, 'stop').mockResolvedValue(undefined)
  const boot = vi.spyOn(host, 'bootDevice').mockImplementation(async ({ id }) => {
    power(id, true)
    return id
  })
  const shutdown = vi.spyOn(host, 'shutdownDevice').mockImplementation(async ({ id }) => {
    power(id, false)
  })
  const service = new SimulatorService({
    dataRoot: root,
    settings: {
      read: () =>
        JSON.stringify({ enabled: true, agentAccessEnabled: true, onboardingCompleted: true }),
      write: () => {},
    },
    serverOrigin: () => ({ httpOrigin: 'http://127.0.0.1:1', wsOrigin: 'ws://127.0.0.1:1' }),
    host,
  })
  cleanups.push(
    () => rm(root, { recursive: true, force: true, maxRetries: 3 }),
    () => service.dispose(),
  )
  const opens = async (threadId: string, deviceId?: string) =>
    (await service.agentOpen({ threadId, deviceId })).device.id
  const lists = (next: SimulatorDevice[]) => {
    listed = next
  }
  return { service, boot, shutdown, opens, list, lists }
}

describe('devices of several chats', () => {
  it('never gives an agent the phone on the cable without its id', async () => {
    const t = await setup([PHONE, PIXEL])
    expect(await t.opens('a')).toBe(PIXEL.id)
    const opened = await t.service.agentOpen({ threadId: 'a', deviceId: PHONE.id })
    expect(opened.quickStart).toContain('the user’s own phone')

    const alone = await setup([PHONE])
    await expect(alone.opens('a')).rejects.toThrow(
      'SM-S911B (deviceId "R5CT1") is the user’s own phone on a cable',
    )
  })

  it('takes the device the chat has, then a free one, never one of another chat', async () => {
    const t = await setup([PIXEL, TABLET])
    expect(await t.opens('a')).toBe(PIXEL.id)
    // Running, but the other chat's.
    expect(await t.opens('b')).toBe(TABLET.id)
    expect(await t.opens('b')).toBe(TABLET.id)
    expect(t.boot).toHaveBeenCalledTimes(2)
    expect(t.service.devicesInOtherChats('b')).toEqual([PIXEL.id])
    await expect(t.opens('c')).rejects.toThrow(
      'Pixel 8 (deviceId "Pixel_8") is in use by another chat',
    )
    expect(await t.opens('c', PIXEL.id)).toBe(PIXEL.id)
  })

  it('takes a device the person started with no chat on screen', async () => {
    const t = await setup([PIXEL, TABLET])
    await t.service.open({ threadId: 'panel:window', deviceId: TABLET.id })
    expect(await t.opens('a')).toBe(TABLET.id)
  })

  it('starts a device once when it is asked for again while it starts', async () => {
    const t = await setup([PIXEL])
    let up = () => {}
    const starting = new Promise<void>((resolve) => (up = resolve))
    t.boot.mockImplementation(async ({ id }) => {
      await starting
      return id
    })
    const first = t.service.open({ threadId: 'a', deviceId: PIXEL.id })
    await vi.waitFor(() => expect(t.boot).toHaveBeenCalledTimes(1))
    const again = t.service.open({ threadId: 'a', deviceId: PIXEL.id })
    // Another chat's agent does not take it for free meanwhile.
    await expect(t.opens('b')).rejects.toThrow('is in use by another chat')
    up()
    await expect(Promise.all([first, again])).resolves.toHaveLength(2)
    expect(t.boot).toHaveBeenCalledTimes(1)
  })

  it('knows an emulator that starts by its name once it is listed by its serial', async () => {
    const t = await setup([PIXEL])
    let up = () => {}
    const starting = new Promise<void>((resolve) => (up = resolve))
    const serial = 'emulator-5554'
    t.boot.mockImplementation(async () => {
      await starting
      return serial
    })
    const first = t.opens('a')
    await vi.waitFor(() => expect(t.boot).toHaveBeenCalledTimes(1))
    t.lists([{ ...PIXEL, id: serial, booted: true }, TABLET])
    // Free is only the other one, which the agent of another chat is told and given.
    await t.service.list()
    expect(t.service.devicesInOtherChats('b')).toEqual([serial])
    expect(t.service.devicesInOtherChats('a')).toEqual([])
    t.boot.mockResolvedValue(TABLET.id)
    expect(await t.opens('b')).toBe(TABLET.id)
    await expect(t.opens('c')).rejects.toThrow(
      `Pixel 8 (deviceId "${serial}") is in use by another chat`,
    )
    up()
    expect(await first).toBe(serial)
    expect(await t.opens('a')).toBe(serial)
  })

  it('keeps a started device for its chat while the list is read again', async () => {
    const t = await setup([PIXEL])
    let read = () => {}
    const reading = new Promise<void>((resolve) => (read = resolve))
    const running = [{ ...PIXEL, booted: true }]
    t.boot.mockImplementation(async ({ id }) => {
      t.lists(running)
      t.list.mockImplementationOnce(async () => {
        await reading
        return { devices: running }
      })
      return id
    })
    const before = t.list.mock.calls.length
    const first = t.opens('a')
    await vi.waitFor(() => expect(t.list.mock.calls.length).toBe(before + 2))
    await expect(t.opens('b')).rejects.toThrow('is in use by another chat')
    read()
    expect(await first).toBe(PIXEL.id)
  })

  it('leaves a device on that another chat has open, asked once or again', async () => {
    const t = await setup([PIXEL])
    await t.opens('a')
    await t.opens('b', PIXEL.id)
    const close = () =>
      t.service.close({ threadId: 'a', deviceId: PIXEL.id, shutdown: true, closedBy: 'agent' })
    const left = [{ deviceId: PIXEL.id, reason: expect.stringContaining('Another chat') }]
    expect(await close()).toEqual({ closed: [PIXEL.id], shutDown: [], leftRunning: left })
    expect(await close()).toEqual({ closed: [], shutDown: [], leftRunning: left })
    expect(t.shutdown).not.toHaveBeenCalled()
    expect(t.service.sessionsForThread('b')).toHaveLength(1)

    await t.service.close({ threadId: 'b' })
    expect(await close()).toEqual({ closed: [], shutDown: [PIXEL.id], leftRunning: [] })
  })

  it('never turns the person’s phone off for an agent', async () => {
    const t = await setup([PHONE])
    await t.opens('a', PHONE.id)
    await expect(
      t.service.close({ threadId: 'a', shutdown: true, closedBy: 'agent' }),
    ).resolves.toMatchObject({ closed: [PHONE.id], shutDown: [] })
    expect(t.shutdown).not.toHaveBeenCalled()
  })
})
