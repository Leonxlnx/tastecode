import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Action, LinkView, ThreadPatch } from '../view/types'

type Request = { id: string; method: string; params: Record<string, unknown> }
/** Nothing leaves the request open; an error refuses it. */
type Answer = object | undefined

/** The native half of the app: the link to the computer and the screens. */
const native = vi.hoisted(() => {
  const listeners = new Map<string, (event: never) => void>()
  return {
    listeners,
    attempt: 0,
    connects: [] as Array<{ key: string; hosts: string[]; port: number; hello: string }>,
    /** The pairing in the Keychain, and whether the phone's own key was thrown away. */
    stored: null as string | null,
    keyForgotten: false,
    requests: [] as Request[],
    answer: (_request: Request): Answer => ({}),
    updates: [] as Array<{ key: string; value: unknown }>,
    results: new Map<string, { result: unknown; error: string | null }>(),
    emit(name: string, event: unknown): void {
      listeners.get(name)?.(event as never)
    },
  }
})

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}))
vi.mock('expo-device', () => ({ deviceName: 'Test Phone', modelName: 'iPhone' }))
vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: {
    addListener: (name: string, listener: (event: never) => void) => {
      native.listeners.set(name, listener)
      return { remove: () => native.listeners.delete(name) }
    },
    deviceKey: () => 'phone-key',
    readPairing: () => native.stored,
    writePairing: (json: string) => {
      native.stored = json
    },
    forgetPairing: () => {
      native.stored = null
      native.keyForgotten = true
    },
    connect: (options: (typeof native.connects)[number]) => {
      native.connects.push(options)
      native.attempt += 1
      return native.attempt
    },
    send: (frame: string) => {
      const request = JSON.parse(frame) as Request
      native.requests.push(request)
      const answer = native.answer(request)
      if (answer === undefined) return true
      const attempt = native.attempt
      const reply =
        answer instanceof Error
          ? { id: request.id, error: { message: answer.message } }
          : { id: request.id, result: answer }
      queueMicrotask(() =>
        native.emit('onLinkFrames', { attempt, frames: [JSON.stringify(reply)] }),
      )
      return true
    },
    close: () => undefined,
    readPreference: () => null,
    writePreference: () => undefined,
  },
}))
vi.mock('../../modules/tastecode-ui', () => ({
  TasteUI: {
    addListener: (name: string, listener: (event: never) => void) => {
      native.listeners.set(name, listener)
      return { remove: () => native.listeners.delete(name) }
    },
    update: (key: string, json: string) => native.updates.push({ key, value: JSON.parse(json) }),
    resolve: (id: string, json: string | null, error: string | null) =>
      native.results.set(id, { result: json === null ? null : JSON.parse(json), error }),
  },
}))

const { startBridge } = await import('./index')
const { catalog, connection, pairingProblem, pairWith, projects, replacedBy, startLink } =
  await import('../state/app')

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

function open(host = '192.168.1.2'): void {
  native.emit('onLinkState', {
    attempt: native.attempt,
    state: 'open',
    host,
    deviceId: 'd',
    serverName: 'Mac',
  })
}

/** The link drops and comes back, as on a change of network. */
async function reconnect(): Promise<void> {
  native.emit('onLinkState', {
    attempt: native.attempt,
    state: 'closed',
    error: 'The link closed',
    code: 'closed',
  })
  connection.reconnectNow()
  open()
  await settle()
}

let nextAction = 0

/** What a screen asks for; its answer lands in `native.results`. */
function ask(action: Action): string {
  nextAction += 1
  const id = `a${nextAction}`
  native.emit('onAction', { id, action: JSON.stringify(action) })
  return id
}

async function act(action: Action): Promise<{ result: unknown; error: string | null } | undefined> {
  const id = ask(action)
  await settle()
  return native.results.get(id)
}

const asked = (method: string) =>
  native.requests.filter((request) => request.method === method).map((request) => request.params)

/** Whether each read of the chat since the last look counted it as read. */
function reads(threadId: string): boolean[] {
  const marks = asked('thread.history')
    .filter((params) => params['threadId'] === threadId)
    .map((params) => params['peek'] !== true)
  native.requests = []
  return marks
}

function turnEnds(threadId: string): void {
  const event = { type: 'turn.completed', turnId: 't1', status: 'completed' }
  const frame = { channel: 'thread.event', data: { threadId, event, seq: 2 } }
  native.emit('onLinkFrames', { attempt: native.attempt, frames: [JSON.stringify(frame)] })
}

const patches = (threadId: string) =>
  native.updates
    .filter((update) => update.key === `thread:${threadId}`)
    .map((update) => update.value as ThreadPatch)

/** A prompt as the computer keeps it once its turn began. */
const prompted = (id: string) => ({
  seq: 1,
  event: {
    type: 'item.completed',
    item: {
      id,
      turnId: 't1',
      type: 'message',
      role: 'user',
      status: 'completed',
      text: 'Hi',
      createdAt: 1,
    },
  },
})

const history = {
  events: [prompted('u')],
  running: false,
  page: { olderCursor: null, snapshotSeq: 1 },
}

/** A computer that has everything the phone asks for. */
function computer(request: Request): Answer {
  switch (request.method) {
    case 'projects.list':
      return { projects: [] }
    case 'thread.history':
      return request.params['afterSeq'] === undefined ? history : { events: [], running: false }
    case 'thread.queue':
      return { items: [], canSteer: false }
    case 'thread.settings':
      return {}
    default:
      return new Error(`not here: ${request.method}`)
  }
}

const paired = { name: 'Mac', key: 'A'.repeat(43), port: 4317, hosts: ['192.168.1.2'] }

/** What a computer's pairing code holds, as the link the system Camera opens. */
function code(name: string, key: string): string {
  const payload = {
    v: 1,
    name,
    key,
    port: 4317,
    hosts: ['192.168.1.9'],
    secret: 'S'.repeat(43),
    expiresAt: Date.now() + 60_000,
  }
  return `tastecode://pair?p=${btoa(JSON.stringify(payload)).replace(/=+$/, '')}`
}

/** A project and a model for New Chat to start with. */
function offerNewChat(): void {
  projects.state.set((current) => ({
    ...current,
    projects: [{ path: '/p', name: 'p', pinned: false, createdAt: 1, sessions: [] }],
  }))
  const model = { id: 'm', displayName: 'M', isDefault: true }
  catalog.state.set({
    status: 'ready',
    sources: [
      {
        provider: 'codex',
        key: 'codex',
        name: 'Codex',
        capabilities: undefined,
        status: 'ready',
        models: [{ ...model, reasoningEfforts: [], serviceTiers: [] }],
      },
    ],
  })
}

beforeEach(() => {
  native.requests = []
  native.updates = []
  native.answer = computer
})

describe('the screens and the computer', () => {
  it('starts with the paired computer', async () => {
    const { pairing } = await import('../state/app')
    pairing.set(paired)
    startBridge()
    startLink()
    open()
    await settle()
    const link = native.updates.filter((update) => update.key === 'link').at(-1)?.value as LinkView
    expect(link).toMatchObject({ paired: true, phase: 'open', computerName: 'Mac' })
  })

  it('reads a chat again when Try Again is tapped after its first read failed', async () => {
    native.answer = (request) =>
      request.method === 'thread.history' ? new Error('history failed') : computer(request)
    await act({ type: 'thread.open', threadId: 'refused' })
    expect(patches('refused').at(-1)?.meta).toMatchObject({
      status: 'error',
      error: 'history failed',
    })
    native.answer = computer
    await act({ type: 'thread.open', threadId: 'refused' })
    expect(asked('thread.history')).toHaveLength(2)
    expect(patches('refused').at(-1)?.meta.status).toBe('ready')
    await act({ type: 'thread.close', threadId: 'refused' })
  })

  it('reads a chat again when it is reopened after its first read failed', async () => {
    native.answer = (request) =>
      request.method === 'thread.history' ? new Error('history failed') : computer(request)
    await act({ type: 'thread.open', threadId: 'reopened' })
    await act({ type: 'thread.close', threadId: 'reopened' })
    native.answer = computer
    await act({ type: 'thread.open', threadId: 'reopened' })
    expect(patches('reopened').at(-1)?.meta.status).toBe('ready')
    await act({ type: 'thread.close', threadId: 'reopened' })
  })

  it('marks a chat read only while it is on screen', async () => {
    await act({ type: 'thread.open', threadId: 'seen' })
    expect(reads('seen')).toEqual([true])

    await act({ type: 'thread.close', threadId: 'seen' })
    turnEnds('seen')
    open()
    await settle()
    expect(reads('seen')).toEqual([false])

    await act({ type: 'thread.open', threadId: 'seen' })
    expect(reads('seen')).toEqual([true])
    await act({ type: 'thread.close', threadId: 'seen' })
  })

  it('counts a turn that ends in front of the reader as read', async () => {
    await act({ type: 'thread.open', threadId: 'watched' })
    reads('watched')
    turnEnds('watched')
    await settle()
    expect(reads('watched')).toEqual([true])
    await act({ type: 'thread.close', threadId: 'watched' })
  })

  it('asks for the list again once an unread chat was opened', async () => {
    projects.state.set((current) => ({
      ...current,
      status: 'ready',
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [
            {
              id: 'fresh',
              title: 'Fresh',
              provider: 'codex',
              createdAt: 1,
              running: false,
              unread: true,
            },
          ],
        },
      ],
    }))
    await act({ type: 'thread.open', threadId: 'fresh' })
    await vi.waitFor(() => expect(asked('projects.list')).toHaveLength(1))
    await act({ type: 'thread.close', threadId: 'fresh' })
  })

  it.each([
    [
      'gives the prompt back',
      'lost',
      'The link to the computer dropped. It may still have done it.',
    ],
    ['keeps a prompt that arrived', 'arrived', null],
  ])('opens a new chat whose first send was not confirmed and %s', async (_, threadId, error) => {
    offerNewChat()
    let recorded: object[] = []
    native.answer = (request) => {
      if (request.method === 'thread.start') return { threadId }
      if (request.method === 'thread.history') return { events: recorded, running: false }
      if (request.method !== 'thread.sendTurn') return computer(request)
      if (threadId === 'arrived')
        recorded = [prompted(String(request.params['clientSubmissionId']))]
      return undefined
    }
    const starting = ask({ type: 'newChat.start', text: 'Do it', attachments: [] })
    await settle()
    await reconnect()
    expect(native.results.get(starting)).toEqual({
      result: { threadId, error },
      error: null,
    })
    await act({ type: 'thread.open', threadId })
    expect(patches(threadId).at(-1)?.meta.status).toBe('ready')
    expect(asked('thread.start')).toHaveLength(1)
    await act({ type: 'thread.close', threadId })
  })

  it('does not give a prompt back while the computer still starts its turn', async () => {
    offerNewChat()
    let recorded: object[] = []
    let id = ''
    native.answer = (request) => {
      if (request.method === 'thread.start') return { threadId: 'slow' }
      if (request.method === 'thread.history') return { events: recorded, running: true }
      if (request.method !== 'thread.sendTurn') return computer(request)
      id = String(request.params['clientSubmissionId'])
      return undefined
    }
    const starting = ask({ type: 'newChat.start', text: 'Do it', attachments: [] })
    await settle()
    await reconnect()
    // The history says that a turn is starting, and has no prompt for it yet.
    expect(native.results.has(starting)).toBe(false)
    await act({ type: 'thread.open', threadId: 'slow' })
    expect(patches('slow').at(-1)?.rows ?? []).toMatchObject([{ kind: 'user', text: 'Do it' }])

    recorded = [prompted(id)]
    const frame = { channel: 'thread.event', data: { threadId: 'slow', ...prompted(id) } }
    native.emit('onLinkFrames', { attempt: native.attempt, frames: [JSON.stringify(frame)] })
    await settle()
    expect(native.results.get(starting)).toEqual({
      result: { threadId: 'slow', error: null },
      error: null,
    })
    expect(asked('thread.sendTurn')).toHaveLength(1)
    await act({ type: 'thread.close', threadId: 'slow' })
  })

  it('reads an open chat anew after the phone was paired again', async () => {
    await act({ type: 'thread.open', threadId: 'left' })
    await act({ type: 'pair', link: code('Mac', paired.key) })
    open()
    native.requests = []
    await act({ type: 'thread.open', threadId: 'left' })
    expect(asked('thread.history')).toHaveLength(1)
    expect(patches('left').at(-1)?.meta.status).toBe('ready')
    await act({ type: 'thread.close', threadId: 'left' })
  })
})

describe('a pairing code for another computer', () => {
  const other = code('Other', 'B'.repeat(43))
  const link = () =>
    native.updates.filter((update) => update.key === 'link').at(-1)?.value as LinkView

  beforeEach(async () => {
    native.stored = JSON.stringify(paired)
    native.keyForgotten = false
    pairWith(code('Mac', paired.key))
    open()
    await settle()
  })

  it('is asked about first, and the same computer is not', () => {
    expect(replacedBy(other)).toEqual({ from: 'Mac', to: 'Other' })
    expect(replacedBy(code('Mac', paired.key))).toBeUndefined()
  })

  it('leaves the old pairing alone until the new computer answers', async () => {
    const before = native.stored
    pairWith(other)
    expect(link()).toMatchObject({ paired: false, pairing: true, computerName: 'Other' })
    expect(native.stored).toBe(before)

    // Cancel on the pairing screen goes back to the computer that was there.
    await act({ type: 'forget' })
    expect(native.keyForgotten).toBe(false)
    expect(native.stored).toBe(before)
    expect(native.connects.at(-1)?.key).toBe(paired.key)
    expect(link()).toMatchObject({ paired: true, computerName: 'Mac' })

    // With nothing left to go back to, forgetting forgets.
    await act({ type: 'forget' })
    expect(native.stored).toBeNull()
    expect(native.keyForgotten).toBe(true)
  })

  it('goes back when the new computer refuses, and says why', () => {
    pairWith(other)
    native.emit('onLinkState', {
      attempt: native.attempt,
      state: 'failed',
      error: 'The pairing code has expired or was already used. Show a new one.',
      code: 'pairing_expired',
    })
    expect(native.connects.at(-1)?.key).toBe(paired.key)
    expect(link()).toMatchObject({ paired: true, computerName: 'Mac' })
    expect(pairingProblem.get()).toMatch(/expired/)
  })

  it('is kept once the new computer answers', async () => {
    pairWith(other)
    open('192.168.1.9')
    await settle()
    expect(JSON.parse(native.stored ?? '')).toMatchObject({ key: 'B'.repeat(43) })
    expect(link()).toMatchObject({ paired: true, phase: 'open' })
    // A refusal from here on is the new computer's own: the old one stays replaced.
    expect(replacedBy(code('Mac', paired.key))).toEqual({ from: 'Mac', to: 'Mac' })
  })
})
