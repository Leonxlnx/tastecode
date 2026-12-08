// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import type { SimulatorHubAccess, SimulatorState } from '@harness/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import type { SimulatorStreamEvents } from './simulator-stream.js'
import { WorkspaceSimulator } from './WorkspaceSimulator.js'

type FakeClient = {
  ticket: string
  events: SimulatorStreamEvents
  started: number
  stopped: number
  images: Array<HTMLImageElement | null>
}

const fake = vi.hoisted(() => ({ clients: [] as FakeClient[], mjpeg: false }))

// No real stream: the stage only sees a client that counts what it is asked to do.
vi.mock('./simulator-stream.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./simulator-stream.js')>()),
  createSimulatorStreamClient: (
    target: { access: SimulatorHubAccess },
    _canvas: HTMLCanvasElement,
    events: SimulatorStreamEvents,
  ) => {
    const client: FakeClient = {
      ticket: target.access.ticket,
      events,
      started: 0,
      stopped: 0,
      images: [],
    }
    fake.clients.push(client)
    return {
      start: () => {
        client.started += 1
        // An iOS stream without WebCodecs falls back to MJPEG inside start().
        if (fake.mjpeg) events.onMjpegFallback(`http://127.0.0.1:1/mjpeg?ticket=${client.ticket}`)
      },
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
  fake.mjpeg = false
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

const access = (ticket: string): SimulatorHubAccess => ({
  httpBase: 'http://127.0.0.1:1/api/device-hub',
  wsBase: 'ws://127.0.0.1:1/api/device-hub',
  ticket,
  expiresAt: Date.now() + 10 * 60_000,
})

function simulator() {
  const tickets: Array<{
    resolve: (access: SimulatorHubAccess) => void
    reject: (error: Error) => void
  }> = []
  const transport = new TestTransport((method) => {
    if (method === 'simulator.state' || method === 'simulator.list') return ready
    if (method === 'simulator.detail')
      return { deviceId: 'IOS-1', platform: 'ios', toggles: {}, supportedActions: [] }
    if (method === 'simulator.hubAccess')
      return new Promise<SimulatorHubAccess>((resolve, reject) => tickets.push({ resolve, reject }))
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
  const grant = async (ticket: string) => {
    await vi.waitFor(() => expect(tickets).toHaveLength(1))
    await act(async () => tickets.shift()!.resolve(access(ticket)))
  }
  const starts = () => fake.clients.reduce((total, client) => total + client.started, 0)
  return { transport, tickets, view, grant, starts }
}

it('waits for a fresh ticket before streaming a stage that was hidden', async () => {
  const { tickets, view, grant, starts } = simulator()
  const rendered = render(view(true))
  await grant('first')
  await vi.waitFor(() => expect(starts()).toBe(1))
  expect(fake.clients[0]).toMatchObject({ ticket: 'first', stopped: 0 })

  rendered.rerender(view(false))
  expect(fake.clients[0]!.stopped).toBe(1)
  for (let reveal = 0; reveal < 3; reveal++) {
    rendered.rerender(view(true))
    await vi.waitFor(() => expect(tickets).toHaveLength(1))
    expect(starts()).toBe(1)
    if (reveal < 2) {
      rendered.rerender(view(false))
      // The superseded request still answers; nobody streams with it.
      await act(async () => tickets.shift()!.resolve(access(`stale ${reveal}`)))
      expect(starts()).toBe(1)
    }
  }
  await grant('fresh')
  await vi.waitFor(() => expect(starts()).toBe(2))
  expect(fake.clients.map((client) => client.ticket)).toEqual(['first', 'fresh'])
})

it('starts the client once per reveal', async () => {
  const { view, grant, starts } = simulator()
  const rendered = render(view(true))
  await grant('first')
  for (let reveal = 1; reveal <= 5; reveal++) {
    rendered.rerender(view(false))
    rendered.rerender(view(true))
    await grant(`reveal ${reveal}`)
    await vi.waitFor(() => expect(fake.clients.at(-1)!.ticket).toBe(`reveal ${reveal}`))
  }
  expect(starts()).toBe(6)
  expect(fake.clients.map((client) => client.stopped)).toEqual([1, 1, 1, 1, 1, 0])
})

it('shows the stage connecting while a reveal waits for its ticket', async () => {
  const { tickets, view, grant } = simulator()
  const rendered = render(view(true))
  await grant('first')
  act(() => fake.clients[0]!.events.onStatus('streaming'))
  expect(screen.queryByText('Connecting to simulator stream…')).toBeNull()

  rendered.rerender(view(false))
  rendered.rerender(view(true))
  await vi.waitFor(() => expect(tickets).toHaveLength(1))
  expect(screen.getByText('Connecting to simulator stream…')).toBeTruthy()
})

it('shows a refused ticket after a reveal without streaming', async () => {
  const { tickets, view, grant, starts } = simulator()
  const rendered = render(view(true))
  await grant('first')
  rendered.rerender(view(false))
  rendered.rerender(view(true))
  await vi.waitFor(() => expect(tickets).toHaveLength(1))
  await act(async () => tickets.shift()!.reject(new Error('Simulator viewing is off.')))
  expect(await screen.findByText('Simulator viewing is off.')).toBeTruthy()
  expect(starts()).toBe(1)
})

it('renews the ticket and streams again once the hub refuses it', async () => {
  const { view, grant, starts } = simulator()
  render(view(true))
  await grant('first')
  await vi.waitFor(() => expect(starts()).toBe(1))
  act(() => fake.clients[0]!.events.onUnauthorized())
  await grant('renewed')
  await vi.waitFor(() => expect(starts()).toBe(2))
  expect(fake.clients.map((client) => client.ticket)).toEqual(['first', 'renewed'])
})
