/**
 * Devices: the iOS simulators and Android emulators TasteCode's server runs (its device hub,
 * on every system: Android everywhere, iOS on a Mac with Xcode), which you and the agents
 * start and use. The window lists them in the right panel's Simulator tool where the desktop
 * host's own iOS simulators don't apply (off macOS); an agent that opens one in the chat on
 * screen brings the tool up on it. Answered by the engine from the server (`simulator.*`).
 */

export type DevicePlatform = 'ios' | 'android'

/** A simulator or emulator the server can start. */
export type Device = {
  id: string
  name: string
  platform: DevicePlatform
  /** The system's version ("18.2", "15"); empty when the server doesn't know. */
  version: string
  /** Started. */
  running: boolean
  /** A real phone on a cable, not a simulator. */
  physical: boolean
  /** The agent of the chat on screen opened it. */
  agent?: boolean
  /** It is being started or shut down now. */
  doing?: 'start' | 'stop'
  /** Why it did not start or shut down, in the server's words, until it is asked again or did
      after all. */
  failed?: string
}

/** Whether a platform's devices can run on this computer, and why not. */
export type DevicePlatformState = { platform: DevicePlatform; available: boolean; reason?: string }

/** What's asked of the devices as a whole, for what's under way (`busy`) and what didn't
    happen (`failed`). `read`: asking the server for them. A start or a shutdown is its
    device's own (`Device.doing`). */
export type DeviceAction = 'read' | 'setup' | 'agents'

/** The devices as they stand, told whole on every change (`devices.state`). */
export type DevicesState = {
  /** False until the server has said. */
  known: boolean
  /** The server runs devices at all (a server without them: the tool says so). */
  available: boolean
  /** Turned on and set up on the server. Off, the tool offers to turn them on. */
  on: boolean
  /** Agents may use them (their device tools are offered to new agent sessions). */
  agents: boolean
  /** The server's device hub getting ready (`installing`, `starting`), or why it can't. */
  hub?: { state: 'installing' | 'starting' | 'failed'; detail?: string }
  platforms: DevicePlatformState[]
  devices: Device[]
  /** What's being done now. */
  busy?: DeviceAction[]
  /** What was asked last and didn't happen, in the server's words, until it is asked again. */
  failed?: { action: DeviceAction; error: string }
}

/** Window → engine. */
export type DevicesClientMessage =
  /** Start hearing about the devices: answered with `devices.state` at once, and again on
      every change, until the window goes. */
  | { type: 'devices.watch' }
  /** Read the devices again (the server looks for new ones). */
  | { type: 'devices.refresh' }
  /** Turns the server's devices on and marks them set up. */
  | { type: 'devices.setup' }
  /** Lets agents use the devices, or stops letting them (new agent sessions). */
  | { type: 'devices.agents'; on: boolean }
  /** Starts a device for the chat on screen (it's attached to that chat's agent too). */
  | { type: 'devices.start'; device: string }
  /** Shuts a device down. */
  | { type: 'devices.stop'; device: string }

/** Engine → window. */
export type DevicesHostMessage =
  | { type: 'devices.state'; devices: DevicesState }
  /** The agent of the chat on screen opened a device: the Simulator tool comes up on it. */
  | { type: 'devices.opened'; device: string; chat: string }
