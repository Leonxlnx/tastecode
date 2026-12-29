import { beforeEach, expect, it, vi } from 'vitest'
import { actions, start } from './outbox'
import { sideChats } from './side-chats'

const fake = vi.hoisted(() => ({
  request: vi.fn(),
  open: vi.fn(),
  push: vi.fn(),
  key: 'one',
  archived: false,
  received: false as boolean | undefined,
}))
vi.mock('../state/app', () => ({
  pairing: { get: () => ({ key: fake.key }), subscribe: vi.fn() },
  connection: {
    onOpen: fake.open,
    onGap: vi.fn(),
    on: fake.push,
    get pairing() {
      return { key: fake.key }
    },
    status: { get: () => ({ phase: 'open' }) },
    request: fake.request,
  },
  projects: {
    touch: vi.fn(),
    refresh: vi.fn(),
    state: { get: () => ({ projects: [{ sessions: [{ id: 't', status: 'queued' }] }] }) },
  },
  catalog: {
    state: {
      subscribe: vi.fn(),
      get: () => ({
        status: 'ready',
        sources: [{ key: 'test', status: 'ready', models: [{ id: 'm' }] }],
      }),
    },
  },
}))
vi.mock('../state/catalog', () => ({ sourceKey: () => 'test' }))
vi.mock('../state/new-chat', () => ({}))

const prompt = {
  type: 'outbox.send',
  owner: 'one',
  source: 'test',
  model: 'm',
  projectPath: '',
  text: 'one',
  threadId: 't',
  id: 'local:1',
  paths: ['file'],
  retry: true,
}
beforeEach(() => {
  fake.key = 'one'
  fake.archived = false
  fake.received = false
  fake.request.mockReset().mockImplementation(async (method: string) => {
    if (method === 'thread.queue') return { received: fake.received, items: [] }
    if (method === 'thread.history') return { events: [] }
    if (method === 'projects.list')
      return {
        projects: [
          {
            sessions: [
              {
                id: 't',
                lifecycle: fake.archived
                  ? { state: 'settled', reason: 'manual' }
                  : { state: 'settled', reason: 'inactivity' },
              },
            ],
          },
        ],
      }
    if (method === 'thread.settings') return {}
    if (method === 'thread.sendTurn') return { queued: false }
    throw Error(method)
  })
})
it('keeps a queue empty when its last removal beats an older read', async () => {
  const update = vi.fn()
  start(update)
  let answer!: (result: unknown) => void
  fake.request.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve
    }),
  )
  fake.open.mock.calls[0]![0]()
  await Promise.resolve()
  expect(fake.request).toHaveBeenCalledWith('thread.queue', { threadId: 't' })
  fake.push.mock.calls[0]![1]({ threadId: 't', items: [] })
  answer({ items: [{ id: 'old' }] })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(update).toHaveBeenLastCalledWith('queues', {})
})

it('validates a live side chat through its parent but never sends to the parent', async () => {
  const side = { ...prompt, threadId: 'side', retry: false }
  sideChats.set('side', 't')
  try {
    await actions['outbox.send']!(side)
    expect(fake.request).toHaveBeenLastCalledWith(
      'thread.sendTurn',
      expect.objectContaining({ threadId: 'side', clientSubmissionId: prompt.id }),
    )
    fake.archived = true
    await expect(actions['outbox.send']!(side)).rejects.toThrow('archived')
  } finally {
    sideChats.clear()
  }
  await expect(actions['outbox.send']!(side)).rejects.toThrow('deleted')
})

it('checks the exact receipt before a retry and keeps the original files and id', async () => {
  await actions['outbox.send']!(prompt)
  expect(fake.request.mock.calls[0]).toEqual([
    'thread.queue',
    { threadId: 't', checkSubmission: 'local:1' },
  ])
  expect(fake.request).toHaveBeenLastCalledWith(
    'thread.sendTurn',
    expect.objectContaining({ clientSubmissionId: 'local:1', attachments: ['file'] }),
  )
})
it('never sends again after losing a successful reply', async () => {
  fake.received = true
  await actions['outbox.send']!(prompt)
  expect(fake.request).toHaveBeenCalledTimes(1)
})
it('holds unknown receipts and changed destinations', async () => {
  fake.received = undefined
  await expect(actions['outbox.send']!(prompt)).rejects.toThrow('Check delivery')
  fake.received = false
  fake.archived = true
  await expect(actions['outbox.send']!(prompt)).rejects.toThrow('archived')
  fake.archived = false
  await expect(actions['outbox.send']!({ ...prompt, model: 'gone' })).rejects.toThrow(
    'Model unavailable',
  )
  fake.key = 'two'
  await expect(actions['outbox.send']!(prompt)).rejects.toThrow('connection')
  expect(fake.request.mock.calls.some(([method]) => method === 'thread.sendTurn')).toBe(false)
})
it('does not send an edit as a legacy move', async () => {
  await expect(actions['outbox.edit']!(prompt)).rejects.toThrow('Update Syntax')
  expect(fake.request).toHaveBeenCalledTimes(1)
})

it('resumes a picture at the computer offset after a dropped reply', async () => {
  const size = 131072
  const image = { ...prompt, upload: 'photo', data: 'a'.repeat(size * 3 + 4) }
  const offsets: number[] = []
  let saved = 0
  let cut = true
  fake.request.mockImplementation(async (method: string, params) => {
    if (method === 'thread.queue') return { queueUpdates: true }
    expect(method).toBe('attachments.saveImage')
    const { piece, data } = params
    expect(piece.id).toBe('photo')
    offsets.push(piece.offset)
    if (piece.offset === saved) saved += data.length
    if (cut && saved === size * 2) {
      cut = false
      throw Error('lost reply')
    }
    return { next: saved, path: piece.last ? 'saved.jpg' : '' }
  })
  await expect(actions['outbox.image']!(image)).rejects.toThrow('lost reply')
  await expect(actions['outbox.image']!(image)).resolves.toMatchObject({ path: 'saved.jpg' })
  expect(offsets).toEqual([0, size, 0, size * 2, size * 3])
  expect(saved).toBe(image.data.length)
})

it('steers only when requested and the computer actually queued the prompt', async () => {
  fake.request.mockImplementation(async (method: string) => {
    if (method === 'projects.list') return { projects: [{ sessions: [{ id: 't' }] }] }
    if (method === 'thread.settings') return {}
    if (method === 'thread.sendTurn') return { queued: true, queuedTurn: { id: 'server-id' } }
    if (method === 'thread.steerQueuedTurn') return {}
    throw Error(method)
  })
  await actions['outbox.send']!({ ...prompt, retry: false, steer: false })
  expect(fake.request.mock.calls.some(([m]) => m === 'thread.steerQueuedTurn')).toBe(false)
  await actions['outbox.send']!({ ...prompt, retry: false, steer: true })
  expect(fake.request).toHaveBeenLastCalledWith('thread.steerQueuedTurn', {
    threadId: 't',
    queuedTurnId: 'server-id',
  })
})
