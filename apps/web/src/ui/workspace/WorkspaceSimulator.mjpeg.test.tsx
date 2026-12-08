// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SimulatorHubAccess, SimulatorState } from '@harness/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import type { SimulatorStreamEvents } from './simulator-stream.js'
import { WorkspaceSimulator } from './WorkspaceSimulator.js'

type FakeClient = {
  events: SimulatorStreamEvents
  stopped: number
  images: Array<HTMLImageElement | null>
}

const fake = vi.hoisted(() => ({ clients: [] as FakeClient[] }))

// No real stream: an iOS client without WebCodecs that records the image it is handed.
vi.mock('./simulator-stream.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./simulator-stream.js')>()),
  createSimulatorStreamClient: (
    target: { access: SimulatorHubAccess },
    _canvas: HTMLCanvasElement,
    events: SimulatorStreamEvents,
  ) => {
    const client: FakeClient = { events, stopped: 0, images: [] }
    fake.clients.push(client)
    return {
      // The real client falls back to MJPEG inside start() when WebCodecs is missing.
      start: () =>
        events.onMjpegFallback(`http://127.0.0.1:1/mjpeg?ticket=${target.access.ticket}`),
      stop: () => {
        client.stopped += 1
      },
      setMjpegImage: (image: HTMLImageElement | null) => {
        client.images.push(image)
      },
      sendTouch: () => undefined,
      sendKey: () => false,
      sendMetaChord: () => false,
      sendText: () => undefined,
      pressButton: () => undefined,
      rotate: () => undefined,
    }
  },
}))

afterEach(() => {
  cleanup()
  fake.clients.length = 0
})

const ready: SimulatorState = {
  enabled: true,
  agentAccessEnabled: false,
  onboardingCompleted: true,
  hostStatus: 'ready',
  platforms: [{ platform: 'ios', available: true }],
  hubInstalled: true,
  agentDeviceInstalled: false,
  tools: {
    hub: { requiredVersion: '0.22.1', installedVersions: [], runningVersion: null },
    agent: { requiredVersion: '0.21.36', installedVersions: [], runningVersion: null },
  },
  devices: [
    {
      id: 'IOS-1',
      name: 'iPhone 17 Pro',
      platform: 'ios',
      booted: true,
      physical: false,
      version: 'iOS 27.0',
    },
  ],
  sessions: [],
  hubBasePath: '/api/device-hub',
  revision: 1,
}

function simulator() {
  let tickets = 0
  const transport = new TestTransport((method) => {
    if (method === 'simulator.state' || method === 'simulator.list') return ready
    if (method === 'simulator.detail')
      return { deviceId: 'IOS-1', platform: 'ios', toggles: {}, supportedActions: [] }
    if (method === 'simulator.hubAccess') {
      tickets += 1
      return {
        httpBase: 'http://127.0.0.1:1/api/device-hub',
        wsBase: 'ws://127.0.0.1:1/api/device-hub',
        ticket: `ticket-${tickets}`,
        expiresAt: Date.now() + 10 * 60_000,
      }
    }
    throw new Error(`Unexpected method ${method}`)
  })
  const view = (active: boolean) => (
    <WorkspaceSimulator
      tabId="sim-1"
      active={active}
      transport={transport}
      initialDeviceId="IOS-1"
    />
  )
  const image = () => document.querySelector<HTMLImageElement>('img.workspace-simulator__media')
  return { view, image }
}

it('keeps the MJPEG image attached through ordinary stage updates', async () => {
  const { view, image } = simulator()
  render(view(true))
  await vi.waitFor(() => expect(image()).toBeTruthy())
  const client = fake.clients[0]!
  expect(client.images).toEqual([image()])

  act(() => client.events.onStatus('streaming'))
  act(() => client.events.onScreen({ width: 1206, height: 2622, orientation: 'portrait' }))
  act(() => client.events.onInputConnected(true))
  fireEvent.click(await screen.findByRole('button', { name: 'Simulator tools' }))
  fireEvent.click(screen.getByRole('button', { name: 'Simulator tools' }))
  await act(async () => undefined)

  // Every detach would remove the image's source and the next attach would reopen the stream.
  const attached = client.images.filter((handed) => handed !== null)
  expect({ attached: attached.length, detached: client.images.length - attached.length }).toEqual({
    attached: 1,
    detached: 0,
  })
  expect(fake.clients).toHaveLength(1)
})

it('hands the mounted image to the client that replaces the stream', async () => {
  const { view, image } = simulator()
  const rendered = render(view(true))
  await vi.waitFor(() => expect(image()).toBeTruthy())
  const shown = image()

  // A refused ticket renews it and starts a new client; the image stays mounted.
  act(() => fake.clients[0]!.events.onUnauthorized())
  await vi.waitFor(() => expect(fake.clients).toHaveLength(2))
  expect(image()).toBe(shown)
  expect(fake.clients[0]!.stopped).toBe(1)
  expect(fake.clients[1]!.images.at(-1)).toBe(shown)

  rendered.rerender(view(false))
  rendered.rerender(view(true))
  await vi.waitFor(() => expect(fake.clients.length).toBeGreaterThan(2))
  expect(fake.clients.at(-1)!.images.at(-1)).toBe(image())
})
