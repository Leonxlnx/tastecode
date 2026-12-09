/**
 * The window's `devices.*` messages (the right panel's Simulator tool off macOS), answered
 * from TasteCode's server: its simulators and emulators (`simulator.state`, `simulator.list`),
 * kept live by its `simulator.changed` push and told to the window whole (`devices.state`) on
 * every change. Starting a device attaches it to the chat on screen, as the classic client's
 * Simulator tab did (`simulator.open` with the chat's thread, or the panel's own when no
 * chat is up), so the chat's agent can use it too. A device the agent of the chat on screen
 * opens (`simulator.opened`) is told to the window, which brings the tool up on it.
 *
 * A server without devices (its `simulator.*` unknown) says so once: the tool then says
 * there's nothing here to run.
 */
import type { ClientMessage, DeviceAction, DevicesState } from '@yolren/contracts'
import type { SimulatorState } from '../core/dev-devices'
import type { Connection, Emit } from '../core/types'

export type DevicesClientMessage = Extract<ClientMessage, { type: `devices.${string}` }>

/** The thread a device started with no chat on screen is attached to. */
export const NO_CHAT = 'panel:window'

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** The server has no such method: a build without devices. */
const unknownMethod = (error: unknown) => /unknown method|method not found/i.test(message(error))

export function createDevicesService(deps: {
  connection: Connection
  emit: Emit
  /** The chat on screen (the window's id) and the server's id for it. */
  shown: () => { chat: string | null; thread: string | undefined }
}): { handle(message: DevicesClientMessage): void } {
  const { connection, emit } = deps
  const request = connection.request
  let server: SimulatorState | undefined
  let missing = false
  let busy: DevicesState['busy']
  let failed: DevicesState['failed']
  let watching = false
  let queued = false

  const stateOf = (): DevicesState => {
    const extras = { ...(busy ? { busy } : {}), ...(failed ? { failed } : {}) }
    if (!server)
      return {
        // Known once the server has said, or couldn't be asked (said in `failed`).
        known: missing || failed !== undefined,
        available: false,
        on: false,
        agents: false,
        platforms: [],
        devices: [],
        ...extras,
      }
    const thread = deps.shown().thread
    const byAgent = new Set(
      server.sessions
        .filter((session) => session.openedBy === 'agent' && session.threadId === thread)
        .map((session) => session.deviceId),
    )
    const hub =
      server.hostStatus === 'installing' || server.hostStatus === 'starting'
        ? {
            state: server.hostStatus,
            ...(server.hostStatusDetail ? { detail: server.hostStatusDetail } : {}),
          }
        : server.hostStatus === 'failed'
          ? {
              state: 'failed' as const,
              ...(server.hostStatusDetail ? { detail: server.hostStatusDetail } : {}),
            }
          : undefined
    return {
      known: true,
      available: true,
      on: server.enabled && server.onboardingCompleted,
      agents: server.agentAccessEnabled,
      ...(hub ? { hub } : {}),
      platforms: server.platforms.map(({ platform, available, reason }) => ({
        platform,
        available,
        ...(reason ? { reason } : {}),
      })),
      devices: server.devices.map((device) => ({
        id: device.id,
        name: device.name,
        platform: device.platform,
        version: device.version,
        running: device.booted,
        physical: device.physical,
        ...(byAgent.has(device.id) ? { agent: true } : {}),
      })),
      ...extras,
    }
  }

  /** Tells the window, once for however many changes came together. */
  const say = () => {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'devices.state', devices: stateOf() })
    })
  }

  /** Asks the server; what it answers becomes the state, what fails is said. */
  const ask = async (
    action: DeviceAction,
    run: () => Promise<SimulatorState | void>,
    device?: string,
  ) => {
    busy = { action, ...(device ? { device } : {}) }
    failed = undefined
    say()
    try {
      const next = await run()
      if (next) server = next
    } catch (error) {
      if (action === 'read' && unknownMethod(error)) missing = true
      else failed = { action, error: message(error), ...(device ? { device } : {}) }
    } finally {
      busy = undefined
      say()
    }
  }

  const read = () =>
    ask('read', async () => {
      const state = await request('simulator.state', {})
      server = state
      say()
      // Set up: the server looks for devices again (the hub may have to start for it).
      return state.enabled && state.onboardingCompleted ? request('simulator.list', {}) : state
    })

  connection.on('simulator.changed', (state) => {
    server = state
    say()
  })

  connection.on('simulator.opened', (event) => {
    const { chat, thread } = deps.shown()
    if (event.openedBy !== 'agent' || !chat || event.threadId !== thread) return
    emit({ type: 'devices.opened', device: event.deviceId, chat })
  })

  // Pushes were missed: read them again.
  connection.onResync(() => {
    if (watching) void read()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'devices.watch': {
          if (watching) return say()
          watching = true
          say()
          void read()
          return
        }
        case 'devices.refresh':
          void read()
          return
        case 'devices.setup':
          void ask('setup', async () => {
            server = await request('simulator.configure', {
              enabled: true,
              onboardingCompleted: true,
            })
            say()
            return request('simulator.list', {})
          })
          return
        case 'devices.agents':
          void ask('agents', () =>
            request('simulator.configure', { agentAccessEnabled: message.on }),
          )
          return
        case 'devices.start': {
          const device = server?.devices.find((one) => one.id === message.device)
          void ask(
            'start',
            async () => {
              await request('simulator.open', {
                threadId: deps.shown().thread ?? NO_CHAT,
                deviceId: message.device,
                ...(device ? { platform: device.platform } : {}),
              })
              return request('simulator.state', {})
            },
            message.device,
          )
          return
        }
        case 'devices.stop':
          void ask(
            'stop',
            async () => {
              await request('simulator.shutdown', { deviceId: message.device })
              return request('simulator.state', {})
            },
            message.device,
          )
          return
      }
    },
  }
}
