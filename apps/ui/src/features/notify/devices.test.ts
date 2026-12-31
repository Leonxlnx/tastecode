// @vitest-environment happy-dom
import type { FleetJob, FleetState } from '@harness/contracts'
import type { HostMessage } from '@yolren/contracts'
import { beforeEach, expect, it, vi } from 'vitest'

const heard = vi.hoisted(() => new Set<(message: HostMessage) => void>())
const tellNote = vi.hoisted(() => vi.fn())
const untell = vi.hoisted(() => vi.fn())
const watched = vi.hoisted(() => ({ chat: null as string | null }))

vi.mock('../../host', () => ({
  host: {
    engine: true,
    on: (listener: (message: HostMessage) => void) => heard.add(listener),
    send: () => {},
  },
}))
vi.mock('./tell', () => ({ tellNote, untell }))
vi.mock('../../chat/store', () => ({
  currentChat: () => watched.chat,
  chatWatched: (id: string) => id === watched.chat,
}))

const job = (id: string, more: Partial<FleetJob> = {}) =>
  ({
    id,
    name: 'Run the tests',
    peerId: 'p1',
    peerName: 'Laptop',
    direction: 'incoming',
    state: 'approval',
    createdAt: 1,
    step: 0,
    ...more,
  }) as FleetJob
const jobs = (...all: FleetJob[]) => {
  const state = { jobs: all } as unknown as FleetState
  for (const listener of heard) listener({ type: 'fleet.state', state })
}

beforeEach(async () => {
  vi.resetModules()
  heard.clear()
  tellNote.mockClear()
  untell.mockClear()
  watched.chat = null
  const { startDeviceNews } = await import('./devices')
  startDeviceNews()
  // The first one reads the whole store: on a computer under load longer than a hook may take.
}, 60_000)

it('tells a step another device asks to run here once, and takes it back when it is answered', () => {
  jobs()
  jobs(job('one'))
  jobs(job('one'))
  expect(tellNote).toHaveBeenCalledExactlyOnceWith({
    tag: 'at:waiting',
    kind: 'needs',
    title: 'Run the tests',
    body: 'Needs you: let Laptop run this here?',
  })
  expect(untell).not.toHaveBeenCalled()
  jobs(job('one', { state: 'running' }))
  expect(untell).toHaveBeenCalledExactlyOnceWith('at:waiting')
})

it('says nothing of what waited already as the app started, or waits for the other device', () => {
  jobs(job('one'))
  jobs(job('one'), job('two', { state: 'waiting' }))
  expect(tellNote).not.toHaveBeenCalled()
})

it('says nothing of a step that asks in the chat before you', () => {
  watched.chat = 'c1'
  const own = { direction: 'outgoing', peerId: 'local' } as const
  jobs()
  jobs(job('one', { ...own, threadId: 'c1' }))
  expect(tellNote).not.toHaveBeenCalled()
  jobs(job('one', { ...own, threadId: 'c1' }), job('two', { ...own, threadId: 'c2' }))
  expect(tellNote.mock.lastCall?.[0]).toMatchObject({ body: 'Needs you: run this here?' })
})
