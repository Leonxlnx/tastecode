import { randomBytes, timingSafeEqual } from 'node:crypto'
import type {
  SimulatorActionInput,
  SimulatorAndroidSetupStatus,
  SimulatorDetail,
  SimulatorDevice,
  SimulatorHostStatus,
  SimulatorHubAccess,
  SimulatorNewOptions,
  SimulatorOpenedEvent,
  SimulatorPlatform,
  SimulatorSession,
  SimulatorState,
} from '@harness/contracts'
import { SIMULATOR_HUB_ROUTE_PREFIX } from '@harness/contracts'
import { z } from 'zod'
import { readSimulatorDetail, runSimulatorAction } from './actions.js'
import {
  agentDeviceConfigPath,
  agentDeviceQuickStart,
  agentDeviceSessionId,
  agentDeviceTargetArgs,
  bindAgentDeviceLauncher,
  pruneAgentDeviceLaunchers,
  removeAgentDeviceLauncher,
  writeAgentDeviceConfig,
} from './agent-shim.js'
import { LocalSimulatorHost, type ReadySimulatorHost, type SimulatorHostSummary } from './host.js'

const HUB_TICKET_TTL_MS = 30 * 60_000
const MAX_ACTIVE_TICKETS = 32

const PersistedSimulatorSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  agentAccessEnabled: z.boolean().default(false),
  onboardingCompleted: z.boolean().default(false),
})

export type PersistedSimulatorSettings = z.infer<typeof PersistedSimulatorSettingsSchema>

export type SimulatorSettingsStore = {
  read(): string | undefined
  write(value: string): void
}

export type SimulatorServiceOptions = {
  readonly dataRoot: string
  readonly settings: SimulatorSettingsStore
  readonly serverOrigin: () => { readonly httpOrigin: string; readonly wsOrigin: string }
  readonly onStateChanged?: (state: SimulatorState) => void
  readonly onOpened?: (event: SimulatorOpenedEvent) => void
  readonly onLog?: (line: string) => void
  readonly host?: LocalSimulatorHost
}

type ActiveTicket = {
  readonly token: string
  readonly expiresAt: number
}

export type AgentDeviceOpenResult = {
  readonly device: SimulatorDevice
  readonly agentDevice: {
    readonly command: string
    readonly targetArgs: readonly string[]
    readonly session: string
  }
  readonly quickStart: string
}

/** What closing a chat's devices did, for the agent that asked. */
export type SimulatorCloseResult = {
  /** Devices this chat no longer has open. */
  readonly closed: readonly string[]
  readonly shutDown: readonly string[]
  /** Asked to be shut down, and still on. */
  readonly leftRunning: readonly { readonly deviceId: string; readonly reason: string }[]
}

/** The thread of a device the person started with no chat on screen: the window's own, no chat. */
const NO_CHAT_THREAD = 'panel:window'

export class SimulatorService {
  readonly #dataRoot: string
  readonly #settingsStore: SimulatorSettingsStore
  readonly #serverOrigin: () => { readonly httpOrigin: string; readonly wsOrigin: string }
  readonly #onStateChanged: (state: SimulatorState) => void
  readonly #onOpened: (event: SimulatorOpenedEvent) => void
  readonly #host: LocalSimulatorHost

  #settings: PersistedSimulatorSettings
  #hostStatus: SimulatorHostStatus
  #hostStatusDetail: string | undefined
  #androidSetupStatus: SimulatorAndroidSetupStatus = 'idle'
  #androidSetupDetail: string | undefined
  #androidSetupInFlight: Promise<SimulatorState> | null = null
  #devices: SimulatorDevice[] = []
  #incompletePlatforms: SimulatorPlatform[] | undefined
  #sessions: SimulatorSession[] = []
  /** Devices that are starting (by `deviceKey`), with the threads that asked for one. */
  #boots = new Map<string, { readonly done: Promise<string>; readonly threads: Set<string> }>()
  #agentLaunchers = new Map<string, string>()
  #tickets: ActiveTicket[] = []
  #revision = 0
  #cachedState: SimulatorState | undefined

  constructor(options: SimulatorServiceOptions) {
    this.#dataRoot = options.dataRoot
    this.#settingsStore = options.settings
    this.#serverOrigin = options.serverOrigin
    this.#onStateChanged = options.onStateChanged ?? (() => undefined)
    this.#onOpened = options.onOpened ?? (() => undefined)
    this.#host = options.host ?? new LocalSimulatorHost(options.dataRoot, options.onLog)
    this.#settings = this.#loadSettings()
    this.#hostStatus = this.#settings.enabled ? 'idle' : 'disabled'
  }

  get enabled(): boolean {
    return this.#settings.enabled
  }

  get agentAccessEnabled(): boolean {
    return this.#settings.enabled && this.#settings.agentAccessEnabled
  }

  currentHost(): ReadySimulatorHost | null {
    return this.#settings.enabled ? this.#host.current() : null
  }

  async state(): Promise<SimulatorState> {
    return this.#buildState()
  }

  async configure(input: {
    readonly enabled?: boolean | undefined
    readonly agentAccessEnabled?: boolean | undefined
    readonly onboardingCompleted?: boolean | undefined
  }): Promise<SimulatorState> {
    const previous = this.#settings
    const next: PersistedSimulatorSettings = {
      enabled: input.enabled ?? previous.enabled,
      agentAccessEnabled:
        input.enabled === false ? false : (input.agentAccessEnabled ?? previous.agentAccessEnabled),
      onboardingCompleted: input.onboardingCompleted ?? previous.onboardingCompleted,
    }
    this.#settings = next
    this.#saveSettings(next)

    if (!next.enabled) {
      await this.#closeAllSessions()
      await this.#host.disable()
      this.#devices = []
      this.#incompletePlatforms = undefined
      this.#hostStatus = 'disabled'
      this.#hostStatusDetail = undefined
      return this.#publishState()
    }

    if (previous.agentAccessEnabled && !next.agentAccessEnabled) {
      await this.#releaseAllAgentSessions()
      await this.#host.stopAgent()
    }

    const summary = await this.#host.summary()
    if (!canListDevices(summary)) {
      this.#hostStatus = 'idle'
      this.#hostStatusDetail = undefined
      return this.#publishState()
    }

    try {
      if (next.agentAccessEnabled) {
        await this.#ensureAgentReady()
      } else {
        await this.#ensureHubReady()
      }
      await this.#refreshDeviceList()
    } catch (error) {
      this.#hostStatus = 'failed'
      this.#hostStatusDetail = error instanceof Error ? error.message : String(error)
      return this.#publishState()
    }

    return this.#publishState()
  }

  async list(): Promise<SimulatorState> {
    if (!this.#settings.enabled) {
      this.#hostStatus = 'disabled'
      this.#hostStatusDetail = undefined
      return this.#buildState()
    }
    const summary = await this.#host.summary()
    if (!canListDevices(summary)) {
      this.#devices = []
      this.#hostStatus = 'idle'
      this.#hostStatusDetail = undefined
      return this.#publishState()
    }
    try {
      await this.#ensureHubReady()
      await this.#refreshDeviceList()
    } catch (error) {
      this.#hostStatus = 'failed'
      this.#hostStatusDetail = error instanceof Error ? error.message : String(error)
    }
    return this.#publishState()
  }

  async open(input: {
    readonly threadId: string
    readonly deviceId: string
    readonly platform?: SimulatorPlatform | undefined
    readonly openedBy?: 'user' | 'agent' | undefined
  }): Promise<{ readonly session: SimulatorSession; readonly device: SimulatorDevice }> {
    if (!this.#settings.enabled) {
      throw new Error('Simulator support is turned off. Enable it in the Simulator panel first.')
    }
    await this.#ensureHubReady()
    if (this.#devices.length === 0) {
      await this.#refreshDeviceList()
    }
    let device = this.#devices.find(
      (candidate) =>
        candidate.id === input.deviceId &&
        (input.platform === undefined || candidate.platform === input.platform),
    )
    if (!device) {
      await this.#refreshDeviceList()
      device = this.#devices.find(
        (candidate) =>
          candidate.id === input.deviceId &&
          (input.platform === undefined || candidate.platform === input.platform),
      )
    }
    if (!device) {
      throw new Error(
        `Simulator "${input.deviceId}" was not found. Refresh the device list and retry.`,
      )
    }

    let effectiveId = device.id
    if (!device.booted) {
      effectiveId = await this.#boot(device, input.threadId)
      const booted = sameDevice(this.#devices, device, effectiveId)
      if (booted) {
        device = booted
        effectiveId = booted.id
      } else {
        device = { ...device, id: effectiveId, booted: true }
      }
    } else {
      await this.#host.attachDevice(device)
    }

    const openedBy = input.openedBy ?? 'user'
    const existingIndex = this.#sessions.findIndex(
      (entry) => entry.threadId === input.threadId && entry.deviceId === effectiveId,
    )
    const session: SimulatorSession = {
      threadId: input.threadId,
      deviceId: effectiveId,
      platform: device.platform,
      openedAt: Date.now(),
      openedBy,
    }
    if (existingIndex >= 0) {
      this.#sessions[existingIndex] = session
    } else {
      this.#sessions.push(session)
    }

    await this.#publishState()
    this.#onOpened({
      threadId: session.threadId,
      deviceId: device.id,
      platform: device.platform,
      name: device.name,
      openedBy,
    })
    return { session, device }
  }

  /**
   * Starts a device once and lists it: who asks for it while it starts waits for the same start.
   * It counts as starting until it is listed, so no other chat's agent takes it for free before
   * the chat that started it has it open.
   */
  #boot(device: SimulatorDevice, threadId: string): Promise<string> {
    const key = deviceKey(device)
    const starting = this.#boots.get(key)
    if (starting) {
      starting.threads.add(threadId)
      return starting.done
    }
    const start = async () => {
      const id = await this.#host.bootDevice(device)
      await this.#refreshDeviceList()
      return id
    }
    const done = start().finally(() => this.#boots.delete(key))
    this.#boots.set(key, { done, threads: new Set([threadId]) })
    return done
  }

  /** `shutdown` leaves a device on that another thread has open, or that is the person's phone. */
  async close(input: {
    readonly threadId: string
    readonly deviceId?: string | undefined
    readonly shutdown?: boolean | undefined
    readonly closedBy?: 'user' | 'agent' | undefined
  }): Promise<SimulatorCloseResult> {
    const matching = this.#sessions.filter(
      (entry) =>
        entry.threadId === input.threadId &&
        (input.deviceId === undefined || entry.deviceId === input.deviceId),
    )
    const matchingKeys = new Set(matching.map((entry) => `${entry.threadId}\0${entry.deviceId}`))
    this.#sessions = this.#sessions.filter(
      (entry) => !matchingKeys.has(`${entry.threadId}\0${entry.deviceId}`),
    )
    for (const session of matching) {
      await this.#releaseAgentSessionFor(session.threadId, session.deviceId)
    }
    const shutDown: string[] = []
    const leftRunning: { deviceId: string; reason: string }[] = []
    // A device this chat has not open (any more) is asked for by its id.
    const asked: ReadonlyArray<{ deviceId: string; platform?: SimulatorPlatform }> =
      matching.length === 0 && input.deviceId !== undefined
        ? [{ deviceId: input.deviceId }]
        : matching
    for (const { deviceId, platform } of input.shutdown ? asked : []) {
      const physical = this.#devices.some((device) => device.id === deviceId && device.physical)
      if (this.#sessions.some((other) => other.deviceId === deviceId)) {
        leftRunning.push({ deviceId, reason: 'Another chat or the user still has it open.' })
      } else if (physical && input.closedBy === 'agent') {
        leftRunning.push({ deviceId, reason: 'It is the user’s own phone; only they turn it off.' })
      } else {
        await this.shutdown(deviceId, platform)
        shutDown.push(deviceId)
      }
    }
    if (matching.length > 0) await this.#publishState()
    return { closed: matching.map((session) => session.deviceId), shutDown, leftRunning }
  }

  async closeThreadSessions(threadId: string): Promise<void> {
    await this.close({ threadId })
  }

  async shutdown(deviceId: string, sessionPlatform?: SimulatorPlatform): Promise<void> {
    if (!this.#settings.enabled) return
    await this.#ensureHubReady()
    const device = this.#devices.find((candidate) => candidate.id === deviceId)
    const sessionMatches = this.#sessions.filter((entry) => entry.deviceId === deviceId)
    const platform = sessionPlatform ?? device?.platform ?? sessionMatches[0]?.platform
    if (!platform) {
      throw new Error(`Simulator "${deviceId}" was not found.`)
    }
    this.#sessions = this.#sessions.filter((entry) => entry.deviceId !== deviceId)
    for (const session of sessionMatches) {
      await this.#releaseAgentSessionFor(session.threadId, session.deviceId)
    }
    await this.#host.shutdownDevice({ id: deviceId, platform })
    await this.#refreshDeviceList().catch(() => undefined)
    await this.#publishState()
  }

  async newOptions(): Promise<SimulatorNewOptions> {
    if (this.#settings.enabled) {
      await this.#ensureHubReady().catch(() => undefined)
    }
    return this.#host.newDeviceOptions()
  }

  async create(input: {
    readonly platform: SimulatorPlatform
    readonly name: string
    readonly runtime: string
    readonly deviceType: string
    readonly boot?: boolean | undefined
  }): Promise<{ readonly device: SimulatorDevice; readonly state: SimulatorState }> {
    if (this.#settings.enabled) {
      await this.#ensureHubReady()
    }
    const device = await this.#host.createDevice(input)
    if (this.#settings.enabled) {
      await this.#refreshDeviceList().catch(() => undefined)
    }
    const state = await this.#publishState()
    const refreshed = sameDevice(state.devices, device) ?? device
    return { device: refreshed, state }
  }

  async remove(input: {
    readonly platform: SimulatorPlatform
    readonly deviceId: string
    readonly name?: string | undefined
  }): Promise<SimulatorState> {
    const existing = this.#devices.find(
      (candidate) => candidate.platform === input.platform && candidate.id === input.deviceId,
    )
    const sessionMatches = this.#sessions.filter(
      (entry) => entry.platform === input.platform && entry.deviceId === input.deviceId,
    )
    this.#sessions = this.#sessions.filter(
      (entry) => !(entry.platform === input.platform && entry.deviceId === input.deviceId),
    )
    for (const session of sessionMatches) {
      await this.#releaseAgentSessionFor(session.threadId, session.deviceId)
    }
    await this.#host.removeDevice({
      platform: input.platform,
      deviceId: input.deviceId,
      name: input.name ?? existing?.name,
    })
    if (this.#settings.enabled && this.#host.current()) {
      await this.#refreshDeviceList().catch(() => undefined)
    } else {
      this.#devices = this.#devices.filter(
        (candidate) => !(candidate.platform === input.platform && candidate.id === input.deviceId),
      )
    }
    return this.#publishState()
  }

  async installAndroid(input: {
    readonly systemImage?: string | undefined
    readonly sdkRoot?: string | undefined
    readonly createDefaultAvd?: boolean | undefined
  }): Promise<SimulatorState> {
    if (this.#androidSetupInFlight) {
      throw new Error('An Android SDK operation is already in progress.')
    }
    const run = (async (): Promise<SimulatorState> => {
      this.#androidSetupStatus = 'installing'
      this.#androidSetupDetail = 'Preparing Android Emulator installation…'
      await this.#publishState()
      let lastPublishAt = Date.now()
      try {
        await this.#host.installAndroidSupport({
          systemImage: input.systemImage,
          sdkRoot: input.sdkRoot,
          createDefaultAvd: input.createDefaultAvd,
          onProgress: (detail) => {
            this.#androidSetupDetail = detail
            const now = Date.now()
            if (now - lastPublishAt >= 500) {
              lastPublishAt = now
              void this.#publishState()
            }
          },
        })
        this.#androidSetupStatus = 'idle'
        this.#androidSetupDetail = undefined
        if (this.#settings.enabled) {
          if (this.#settings.agentAccessEnabled) {
            await this.#ensureAgentReady().catch(() => undefined)
          } else {
            await this.#ensureHubReady().catch(() => undefined)
          }
          await this.#refreshDeviceList().catch(() => undefined)
        }
        return await this.#publishState()
      } catch (error) {
        this.#androidSetupStatus = 'failed'
        this.#androidSetupDetail = error instanceof Error ? error.message : String(error)
        await this.#publishState()
        throw error
      }
    })()

    this.#androidSetupInFlight = run
    try {
      return await run
    } finally {
      if (this.#androidSetupInFlight === run) this.#androidSetupInFlight = null
    }
  }

  async uninstallAndroidImage(packageId: string): Promise<SimulatorState> {
    if (this.#androidSetupInFlight) {
      throw new Error('An Android SDK operation is already in progress.')
    }
    const run = (async (): Promise<SimulatorState> => {
      this.#androidSetupStatus = 'removing'
      this.#androidSetupDetail = `Removing ${packageId}…`
      await this.#publishState()
      try {
        await this.#host.uninstallAndroidImage(packageId)
        this.#androidSetupStatus = 'idle'
        this.#androidSetupDetail = undefined
        if (this.#settings.enabled && this.#host.current()) {
          await this.#refreshDeviceList().catch(() => undefined)
        }
        return await this.#publishState()
      } catch (error) {
        this.#androidSetupStatus = 'failed'
        this.#androidSetupDetail = error instanceof Error ? error.message : String(error)
        await this.#publishState()
        throw error
      }
    })()

    this.#androidSetupInFlight = run
    try {
      return await run
    } finally {
      if (this.#androidSetupInFlight === run) this.#androidSetupInFlight = null
    }
  }

  async detail(deviceId: string): Promise<SimulatorDetail> {
    if (!this.#settings.enabled) {
      throw new Error('Simulator support is turned off.')
    }
    const host = await this.#ensureHubReady()
    const device = this.#devices.find((candidate) => candidate.id === deviceId)
    const platform =
      device?.platform ?? this.#sessions.find((entry) => entry.deviceId === deviceId)?.platform
    if (!platform) throw new Error(`Simulator "${deviceId}" was not found.`)
    return readSimulatorDetail(host, deviceId, platform)
  }

  async action(input: SimulatorActionInput): Promise<SimulatorDetail> {
    if (!this.#settings.enabled) {
      throw new Error('Simulator support is turned off.')
    }
    const host = await this.#ensureHubReady()
    const device = this.#devices.find((candidate) => candidate.id === input.deviceId)
    const platform =
      device?.platform ??
      this.#sessions.find((entry) => entry.deviceId === input.deviceId)?.platform
    if (!platform) throw new Error(`Simulator "${input.deviceId}" was not found.`)
    return runSimulatorAction(host, platform, input)
  }

  async screenshot(
    deviceId: string,
  ): Promise<{ readonly device: SimulatorDevice; readonly png: Uint8Array }> {
    if (!this.#settings.enabled) {
      throw new Error('Simulator support is turned off.')
    }
    await this.#ensureHubReady()
    let device = this.#devices.find((candidate) => candidate.id === deviceId)
    if (!device) {
      await this.#refreshDeviceList()
      device = this.#devices.find((candidate) => candidate.id === deviceId)
    }
    if (!device) throw new Error(`Simulator "${deviceId}" was not found.`)
    const png = await this.#host.screenshotDevice(device)
    return { device, png }
  }

  /** The devices other chats have open or are starting, for an agent that looks for one. */
  devicesInOtherChats(threadId: string): string[] {
    const other = (user: string) => user !== threadId && user !== NO_CHAT_THREAD
    const open = this.#sessions.filter((entry) => other(entry.threadId))
    const starting = this.#devices.filter((device) =>
      [...(this.#boots.get(deviceKey(device))?.threads ?? [])].some(other),
    )
    return [
      ...new Set([...open.map((entry) => entry.deviceId), ...starting.map((device) => device.id)]),
    ]
  }

  sessionsForThread(threadId: string): SimulatorSession[] {
    return this.#sessions.filter((entry) => entry.threadId === threadId)
  }

  /** Agent MCP `device_open`: opens device in panel, starts agent-device daemon, writes bound launcher. */
  async agentOpen(input: {
    readonly threadId: string
    readonly deviceId?: string | undefined
    readonly platform?: SimulatorPlatform | undefined
  }): Promise<AgentDeviceOpenResult> {
    if (!this.#settings.enabled) {
      throw new Error(
        'Simulator support is off. Ask the user to enable it in the Simulator panel before starting simulators.',
      )
    }
    if (!this.#settings.agentAccessEnabled) {
      throw new Error(
        'Agent simulator access is turned off. Ask the user to enable "Allow agents to control simulators" in Settings → Simulator or the Simulator panel.',
      )
    }
    const ready = await this.#ensureAgentReady()
    await this.#refreshDeviceList()

    let target: SimulatorDevice | undefined
    if (input.deviceId !== undefined) {
      target = this.#devices.find(
        (candidate) =>
          candidate.id === input.deviceId &&
          (input.platform === undefined || candidate.platform === input.platform),
      )
      if (!target) {
        throw new Error(
          `No simulator "${input.deviceId}" was found. Call device_list for current ids.`,
        )
      }
    } else {
      target = this.#deviceFor(input.threadId, input.platform)
    }

    const opened = await this.open({
      threadId: input.threadId,
      deviceId: target.id,
      platform: target.platform,
      openedBy: 'agent',
    })

    const configPath = agentDeviceConfigPath(this.#dataRoot, 'local')
    await writeAgentDeviceConfig(configPath, ready.agentDevice)
    const session = agentDeviceSessionId(input.threadId, opened.device.id)
    const targetArgs = [
      ...agentDeviceTargetArgs(opened.device),
      '--config',
      configPath,
      '--session',
      session,
    ]
    const command = await bindAgentDeviceLauncher({
      dataRoot: this.#dataRoot,
      entryPath: ready.agentDevice.entryPath,
      session,
      targetArgs,
    })
    this.#agentLaunchers.set(session, command)
    return {
      device: opened.device,
      agentDevice: { command, targetArgs, session },
      quickStart: agentDeviceQuickStart(opened.device, command),
    }
  }

  /**
   * The device of an agent that named none: one its chat has open, else a running one that is
   * free, else one that is off. A phone on the cable and a device another chat works in are
   * never taken without their id.
   */
  #deviceFor(threadId: string, platform: SimulatorPlatform | undefined): SimulatorDevice {
    const candidates = this.#devices.filter(
      (candidate) => platform === undefined || candidate.platform === platform,
    )
    if (candidates.length === 0) {
      throw new Error(
        platform
          ? `No ${platform} simulators were found. Call device_list to see why.`
          : 'No simulators or emulators were found. Call device_list to see why.',
      )
    }
    const users = (device: SimulatorDevice) => [
      ...this.#sessions
        .filter((session) => session.deviceId === device.id)
        .map((session) => session.threadId),
      ...(this.#boots.get(deviceKey(device))?.threads ?? []),
    ]
    const own = candidates.findLast((device) => users(device).includes(threadId))
    if (own) return own
    const inUse = (device: SimulatorDevice) => users(device).some((user) => user !== NO_CHAT_THREAD)
    const free = candidates.filter((device) => !device.physical && !inUse(device))
    if (free.length === 0) {
      const choices = candidates.map(
        (device) =>
          `${device.name} (deviceId "${device.id}") ${device.physical ? 'is the user’s own phone on a cable' : 'is in use by another chat'}`,
      )
      throw new Error(
        `No simulator or emulator is free: ${choices.join('; ')}. To use one of these anyway, ask the user first, then pass its deviceId.`,
      )
    }
    if (new Set(free.map((device) => device.platform)).size > 1) {
      throw new Error('Both iOS and Android devices are available; pass platform or deviceId.')
    }
    return free.find((device) => device.booted) ?? free[0]!
  }

  async agentScreenshot(input: {
    readonly threadId: string
    readonly deviceId?: string | undefined
  }): Promise<{ readonly device: SimulatorDevice; readonly png: Uint8Array }> {
    const threadSessions = this.sessionsForThread(input.threadId)
    const session =
      input.deviceId === undefined
        ? threadSessions.at(-1)
        : threadSessions.find((entry) => entry.deviceId === input.deviceId)
    if (!session) {
      throw new Error(
        input.deviceId === undefined
          ? 'No simulator is open in this thread. Call device_open first.'
          : `Simulator "${input.deviceId}" is not open in this thread. Call device_open first.`,
      )
    }
    return this.screenshot(session.deviceId)
  }

  mintHubAccess(): SimulatorHubAccess {
    const now = Date.now()
    this.#tickets = this.#tickets.filter((entry) => entry.expiresAt > now)
    const token = randomBytes(32).toString('base64url')
    const expiresAt = now + HUB_TICKET_TTL_MS
    this.#tickets.push({ token, expiresAt })
    if (this.#tickets.length > MAX_ACTIVE_TICKETS) {
      this.#tickets.splice(0, this.#tickets.length - MAX_ACTIVE_TICKETS)
    }
    const { httpOrigin, wsOrigin } = this.#serverOrigin()
    return {
      httpBase: `${httpOrigin}${SIMULATOR_HUB_ROUTE_PREFIX}`,
      wsBase: `${wsOrigin}${SIMULATOR_HUB_ROUTE_PREFIX}`,
      ticket: token,
      expiresAt,
    }
  }

  verifyHubTicket(candidate: string | null | undefined): boolean {
    if (!candidate) return false
    const now = Date.now()
    this.#tickets = this.#tickets.filter((entry) => entry.expiresAt > now)
    const supplied = Buffer.from(candidate)
    for (const active of this.#tickets) {
      const expected = Buffer.from(active.token)
      if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) {
        return true
      }
    }
    return false
  }

  async dispose(): Promise<void> {
    this.#tickets = []
    await this.#releaseAllAgentSessions()
    await pruneAgentDeviceLaunchers(this.#dataRoot, new Set()).catch(() => undefined)
    await this.#host.stop()
  }

  #loadSettings(): PersistedSimulatorSettings {
    const raw = this.#settingsStore.read()
    if (!raw) return { enabled: false, agentAccessEnabled: false, onboardingCompleted: false }
    try {
      return PersistedSimulatorSettingsSchema.parse(JSON.parse(raw))
    } catch {
      return { enabled: false, agentAccessEnabled: false, onboardingCompleted: false }
    }
  }

  #saveSettings(settings: PersistedSimulatorSettings): void {
    this.#settingsStore.write(JSON.stringify(settings))
  }

  async #ensureHubReady(): Promise<ReadySimulatorHost> {
    const ready = await this.#host.ensureReady((phase, detail) => {
      this.#hostStatus = phase
      this.#hostStatusDetail = detail
      void this.#publishState()
    })
    this.#hostStatus = 'ready'
    return ready
  }

  async #ensureAgentReady(): Promise<
    ReadySimulatorHost & { readonly agentDevice: NonNullable<ReadySimulatorHost['agentDevice']> }
  > {
    const ready = await this.#host.ensureAgentReady((phase, detail) => {
      this.#hostStatus = phase
      this.#hostStatusDetail = detail
      void this.#publishState()
    })
    this.#hostStatus = 'ready'
    return ready
  }

  async #refreshDeviceList(): Promise<void> {
    const listed = await this.#host.listDevices()
    this.#devices = listed.devices
    this.#hostStatusDetail = listed.detail
    this.#incompletePlatforms = listed.incompletePlatforms
  }

  async #releaseAgentSessionFor(threadId: string, deviceId: string): Promise<void> {
    const session = agentDeviceSessionId(threadId, deviceId)
    const hadLauncher = this.#agentLaunchers.delete(session)
    if (hadLauncher) {
      await this.#host.releaseAgentSession(session).catch(() => undefined)
    }
    await removeAgentDeviceLauncher(this.#dataRoot, session)
  }

  async #releaseAllAgentSessions(): Promise<void> {
    const sessions = [...this.#agentLaunchers.keys()]
    this.#agentLaunchers.clear()
    await Promise.allSettled(
      sessions.map(async (session) => {
        await this.#host.releaseAgentSession(session).catch(() => undefined)
        await removeAgentDeviceLauncher(this.#dataRoot, session)
      }),
    )
  }

  async #closeAllSessions(): Promise<void> {
    this.#sessions = []
    await this.#releaseAllAgentSessions()
  }

  async #buildState(): Promise<SimulatorState> {
    const summary = await this.#host.summary()
    const state: SimulatorState = {
      enabled: this.#settings.enabled,
      agentAccessEnabled: this.#settings.agentAccessEnabled,
      onboardingCompleted: this.#settings.onboardingCompleted,
      hostStatus: this.#hostStatus,
      ...(this.#hostStatusDetail ? { hostStatusDetail: this.#hostStatusDetail } : {}),
      platforms: summary.platforms,
      hubInstalled: summary.hubInstalled,
      agentDeviceInstalled: summary.agentDeviceInstalled,
      tools: summary.tools,
      androidSdk: summary.androidSdk,
      androidSetupStatus: this.#androidSetupStatus,
      ...(this.#androidSetupDetail ? { androidSetupDetail: this.#androidSetupDetail } : {}),
      devices: [...this.#devices],
      sessions: [...this.#sessions],
      hubBasePath: SIMULATOR_HUB_ROUTE_PREFIX,
      ...(this.#incompletePlatforms && this.#incompletePlatforms.length > 0
        ? { incompletePlatforms: [...this.#incompletePlatforms] }
        : {}),
      revision: this.#revision,
    }
    this.#cachedState = state
    return state
  }

  async #publishState(): Promise<SimulatorState> {
    this.#revision += 1
    const state = await this.#buildState()
    this.#onStateChanged(state)
    return state
  }

  get cachedState(): SimulatorState | undefined {
    return this.#cachedState
  }
}

/**
 * Whether any platform can discover existing devices. Android emulators and attached devices
 * can be listed with `adb` and `emulator` even when the optional command-line tools
 * (`avdmanager`/`sdkmanager`, only needed to create new AVDs) are not installed.
 */
function canListDevices(summary: SimulatorHostSummary): boolean {
  return (
    summary.platforms.some((platform) => platform.available) ||
    (summary.androidSdk.adb && summary.androidSdk.emulator)
  )
}

/**
 * What a device keeps while it starts: an Android emulator is listed by its AVD's name until it
 * runs, then by its serial.
 */
function deviceKey(device: SimulatorDevice): string {
  const emulator = device.platform === 'android' && !device.physical
  return `${device.platform}:${emulator ? 'avd' : 'id'}:${emulator ? device.name : device.id}`
}

function sameDevice(
  devices: readonly SimulatorDevice[],
  device: SimulatorDevice,
  bootId?: string,
): SimulatorDevice | undefined {
  // A serial-less Android boot returns the AVD name, which can still list a stopped definition.
  const bootedByName =
    device.platform === 'android' &&
    !device.physical &&
    bootId === device.id &&
    bootId === device.name
  const onPlatform = devices.filter(
    (candidate) => candidate.platform === device.platform && (!bootedByName || !candidate.physical),
  )
  const exact = onPlatform.find((candidate) => candidate.id === (bootId ?? device.id))
  // A stable iOS UDID or a reported Android serial can be missing from a stale list.
  if (device.platform === 'ios' || (bootId !== undefined && !bootedByName)) return exact
  if (exact && (!bootedByName || exact.booted)) return exact
  const named = onPlatform.filter((candidate) => candidate.name === device.name)
  const booted = named.filter((candidate) => candidate.booted)
  if (booted.length === 1) return booted[0]
  return exact ?? (booted.length === 0 && named.length === 1 ? named[0] : undefined)
}
