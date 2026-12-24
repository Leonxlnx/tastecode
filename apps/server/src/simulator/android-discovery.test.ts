import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SimulatorDevice } from '@harness/contracts'
import type { LocalSimulatorHost, SimulatorHostSummary } from './host.js'
import { SimulatorService } from './service.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)),
  )
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tastecode-sim-s103-'))
  tempDirs.push(dir)
  return dir
}

function makeFakeHost(summary: SimulatorHostSummary, devices: SimulatorDevice[]) {
  const ensureReady = vi.fn(async () => ({
    origin: 'http://127.0.0.1:44100',
    helpers: { ios: 44101, android: 44102 },
    agentDevice: null,
    run: vi.fn(),
  }))
  const listDevices = vi.fn(async () => ({ devices }))
  const host = {
    summary: vi.fn(async () => summary),
    current: vi.fn(() => null),
    ensureReady,
    ensureAgentReady: ensureReady,
    listDevices,
    disable: vi.fn(async () => undefined),
    stopAgent: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    releaseAgentSession: vi.fn(async () => undefined),
  } as unknown as LocalSimulatorHost
  return { host, ensureReady, listDevices }
}

function androidSummary(flags: {
  adb: boolean
  emulator: boolean
  cmdlineTools: boolean
}): SimulatorHostSummary {
  const androidAvailable = flags.adb && flags.emulator && flags.cmdlineTools
  return {
    platforms: [
      { platform: 'ios', available: false, reason: 'iOS Simulators need macOS with Xcode.' },
      androidAvailable
        ? { platform: 'android', available: true }
        : {
            platform: 'android',
            available: false,
            reason:
              'Android SDK Command-line Tools are missing from C:\\Android\\Sdk. Click Install Android Emulator to set them up.',
          },
    ],
    hubInstalled: true,
    agentDeviceInstalled: false,
    tools: {
      hub: { installed: null, running: null, target: '1.0.0', outdated: false },
      agent: { installed: null, running: null, target: '1.0.0', outdated: false },
    },
    androidSdk: {
      root: 'C:\\Android\\Sdk',
      defaultRoot: 'C:\\Android\\Sdk',
      adb: flags.adb,
      emulator: flags.emulator,
      cmdlineTools: flags.cmdlineTools,
      javaAvailable: false,
      javaPath: null,
      hostAbi: 'x86_64',
      systemImages: [],
    },
  }
}

describe('S103: Android emulator discovery without optional cmdline-tools', () => {
  it('starts the hub and discovers AVDs in configure() and list() when adb and emulator exist but cmdlineTools is missing', async () => {
    const dataRoot = await makeTempDir()
    const avd: SimulatorDevice = {
      id: 'Pixel_8_API_35',
      name: 'Pixel_8_API_35',
      platform: 'android',
      version: 'Android',
      booted: false,
      physical: false,
    }
    const { host, ensureReady, listDevices } = makeFakeHost(
      androidSummary({ adb: true, emulator: true, cmdlineTools: false }),
      [avd],
    )
    let stored: string | undefined
    const service = new SimulatorService({
      dataRoot,
      settings: {
        read: () => stored,
        write: (value) => {
          stored = value
        },
      },
      serverOrigin: () => ({
        httpOrigin: 'http://127.0.0.1:4311',
        wsOrigin: 'ws://127.0.0.1:4311',
      }),
      host,
    })

    const configured = await service.configure({ enabled: true })
    expect(ensureReady).toHaveBeenCalledTimes(1)
    expect(listDevices).toHaveBeenCalledTimes(1)
    expect(configured.hostStatus).toBe('ready')
    expect(configured.devices).toEqual([avd])
    // Still keeps the missing command-line tools reason for creating new devices.
    const androidPlatform = configured.platforms.find((p) => p.platform === 'android')
    expect(androidPlatform?.available).toBe(false)
    expect(androidPlatform?.reason).toContain('Command-line Tools')

    const listed = await service.list()
    expect(listDevices).toHaveBeenCalledTimes(2)
    expect(listed.devices).toEqual([avd])
    expect(listed.hostStatus).toBe('ready')
  })

  it('still stays idle and skips hub start when adb or emulator is missing and iOS is unavailable', async () => {
    const dataRoot = await makeTempDir()
    const { host, ensureReady, listDevices } = makeFakeHost(
      androidSummary({ adb: true, emulator: false, cmdlineTools: false }),
      [],
    )
    let stored: string | undefined
    const service = new SimulatorService({
      dataRoot,
      settings: {
        read: () => stored,
        write: (value) => {
          stored = value
        },
      },
      serverOrigin: () => ({
        httpOrigin: 'http://127.0.0.1:4311',
        wsOrigin: 'ws://127.0.0.1:4311',
      }),
      host,
    })

    const configured = await service.configure({ enabled: true })
    expect(ensureReady).not.toHaveBeenCalled()
    expect(listDevices).not.toHaveBeenCalled()
    expect(configured.hostStatus).toBe('idle')
    expect(configured.devices).toEqual([])

    const listed = await service.list()
    expect(ensureReady).not.toHaveBeenCalled()
    expect(listDevices).not.toHaveBeenCalled()
    expect(listed.hostStatus).toBe('idle')
    expect(listed.devices).toEqual([])
  })
})
