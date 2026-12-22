import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SimulatorDevice } from '@harness/contracts'
import { LocalSimulatorHost } from './host.js'
import { SimulatorService } from './service.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const iphone = (id: string, version: string, booted: boolean): SimulatorDevice => ({
  id,
  name: 'iPhone 17 Pro',
  platform: 'ios',
  version,
  booted,
  physical: false,
})

describe('opening a simulator', () => {
  let host: LocalSimulatorHost
  let service: SimulatorService

  beforeEach(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tastecode-sim-match-'))
    roots.push(root)
    host = new LocalSimulatorHost(root)
    vi.spyOn(host, 'summary').mockResolvedValue({
      platforms: [
        { platform: 'ios', available: true },
        { platform: 'android', available: true },
      ],
      hubInstalled: true,
      agentDeviceInstalled: true,
      androidSdk: {
        root: null,
        defaultRoot: root,
        adb: false,
        emulator: false,
        cmdlineTools: false,
        javaAvailable: false,
        javaPath: null,
        hostAbi: 'x86_64',
        systemImages: [],
      },
      tools: {
        hub: { requiredVersion: '0.22.1', installedVersions: ['0.22.1'], runningVersion: '0.22.1' },
        agent: {
          requiredVersion: '0.21.36',
          installedVersions: ['0.21.36'],
          runningVersion: '0.21.36',
        },
      },
    })
    const ready = {
      origin: 'http://127.0.0.1:49999',
      helpers: { serveSimAxSettings: null, serveSimCli: null },
      agentDevice: null,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
    }
    vi.spyOn(host, 'current').mockReturnValue(ready)
    vi.spyOn(host, 'ensureReady').mockResolvedValue(ready)
    let settings: string | undefined = JSON.stringify({
      enabled: true,
      agentAccessEnabled: true,
      onboardingCompleted: true,
    })
    service = new SimulatorService({
      dataRoot: root,
      settings: { read: () => settings, write: (value) => (settings = value) },
      serverOrigin: () => ({
        httpOrigin: 'http://127.0.0.1:4311',
        wsOrigin: 'ws://127.0.0.1:4311',
      }),
      host,
    })
  })

  const avd: SimulatorDevice = {
    platform: 'android',
    id: 'Pixel_9',
    name: 'Pixel_9',
    version: 'Android',
    booted: false,
    physical: false,
  }
  const running = { ...avd, id: 'emulator-5554', booted: true }

  function androidBoot(devices: SimulatorDevice[], response: { ok: true; serial?: string }) {
    vi.spyOn(host, 'listDevices')
      .mockResolvedValueOnce({ devices: [avd] })
      .mockResolvedValueOnce({ devices })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(response))
    return service.open({ threadId: 'thread-1', deviceId: avd.id })
  }

  it('uses the running Android serial when boot omits it', async () => {
    const screenshot = vi.spyOn(host, 'screenshotDevice').mockResolvedValue(new Uint8Array())
    const opened = await androidBoot([avd, running], { ok: true })

    expect(opened.session.deviceId).toBe(running.id)
    expect(opened.device).toEqual(running)
    expect(service.cachedState?.sessions).toEqual([opened.session])
    await service.agentScreenshot({ threadId: opened.session.threadId })
    expect(screenshot).toHaveBeenCalledWith(running)
  })

  it('keeps the reported Android serial when two instances share the AVD name', async () => {
    const requested = { ...running, id: 'emulator-5556' }
    const opened = await androidBoot([avd, running, requested], { ok: true, serial: requested.id })

    expect(opened.device).toEqual(requested)
    expect(opened.session.deviceId).toBe(requested.id)
  })

  it('keeps the reported Android serial when the refreshed list omits it', async () => {
    const serial = 'emulator-5556'
    const opened = await androidBoot([avd, running], { ok: true, serial })

    expect(opened.session.deviceId).toBe(serial)
    expect(opened.device).toEqual({ ...avd, id: serial, booted: true })
    expect(service.cachedState?.sessions).toEqual([opened.session])
  })

  it('keeps the AVD id when two running instances share its name and boot omits the serial', async () => {
    const other = { ...running, id: 'emulator-5556' }
    const opened = await androidBoot([running, other, avd], { ok: true })

    expect(opened.device.id).toBe(avd.id)
    expect(opened.session.deviceId).toBe(avd.id)
  })

  it('ignores a physical Android namesake when resolving a booted AVD', async () => {
    const phone = { ...running, id: 'usb-device', physical: true }
    const opened = await androidBoot([phone, running, avd], { ok: true })

    expect(opened.device).toEqual(running)
    expect(opened.session.deviceId).toBe(running.id)
  })

  it('keeps the booted iOS UDID when a stale refresh lists only a namesake', async () => {
    const requested = iphone('SIM-IOS-27', 'iOS 27.0', false)
    const other = iphone('SIM-IOS-26', 'iOS 26.0', true)
    vi.spyOn(host, 'listDevices')
      .mockResolvedValueOnce({ devices: [requested, other] })
      .mockResolvedValue({ devices: [other] })
    vi.spyOn(host, 'bootDevice').mockResolvedValue(requested.id)
    const shutdown = vi.spyOn(host, 'shutdownDevice').mockResolvedValue(undefined)

    const opened = await service.open({ threadId: 'thread-1', deviceId: requested.id })
    expect(opened.device).toEqual({ ...requested, booted: true })
    expect(opened.session.deviceId).toBe(requested.id)
    expect(service.cachedState?.sessions).toEqual([opened.session])

    await service.close({ threadId: 'thread-1', shutdown: true })
    expect(shutdown).toHaveBeenCalledWith({ id: requested.id, platform: 'ios' })
  })

  it('keeps the created iOS UDID when a stale refresh lists only a namesake', async () => {
    const created = iphone('SIM-IOS-27', 'iOS 27.0', false)
    vi.spyOn(host, 'createDevice').mockResolvedValue(created)
    vi.spyOn(host, 'listDevices').mockResolvedValue({
      devices: [iphone('SIM-IOS-26', 'iOS 26.0', true)],
    })

    const result = await service.create({
      platform: 'ios',
      name: created.name,
      runtime: 'iOS 27.0',
      deviceType: 'iPhone 17 Pro',
    })
    expect(result.device).toEqual(created)
  })

  it('attaches the requested device, not a booted namesake on another runtime', async () => {
    let devices = [iphone('SIM-IOS-26', 'iOS 26.0', true), iphone('SIM-IOS-27', 'iOS 27.0', false)]
    vi.spyOn(host, 'listDevices').mockImplementation(async () => ({ devices }))
    vi.spyOn(host, 'bootDevice').mockImplementation(async (device) => {
      devices = devices.map((entry) =>
        entry.id === device.id ? { ...entry, booted: true } : entry,
      )
      return device.id
    })
    vi.spyOn(host, 'attachDevice').mockResolvedValue(undefined)

    const opened = await service.open({ threadId: 'thread-1', deviceId: 'SIM-IOS-27' })

    expect(opened.device.id).toBe('SIM-IOS-27')
    expect(opened.session.deviceId).toBe('SIM-IOS-27')
  })
})
