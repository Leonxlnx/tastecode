// Where a new chat starts, through the chat half: `chat.send { where }` reaches
// `thread.start { isolate, baseRef }`, and the chat's id is known to the git half after.
import { methods } from '@harness/contracts'
import type { ChatWhere, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TestTransport, type TestRequestResolver } from '../../../../web/src/test-transport.js'
import { createChatService } from '../chat/service'
import { createConnection } from '../core/connection'
import type { MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'

type Projects = ResultOf<'projects.list'>['projects']

const PROJECTS: Projects = [
  { path: 'E:/work/app', name: 'app', pinned: false, createdAt: 1, sessions: [] },
]

const SOURCES: Source[] = [
  {
    id: 'codex',
    ref: { provider: 'codex' },
    name: 'Codex',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: true,
      approvals: true,
      images: true,
    },
    models: [],
    modelsState: 'ready',
  },
]

const roster: RosterStore = {
  known: true,
  sources: () => SOURCES,
  source: (id) => SOURCES.find((one) => one.id === id),
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

const kept = (): Kept => {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine() {
  const answers: Answers = {
    'projects.list': () => ({ projects: PROJECTS }),
    'projects.createChatFolder': () => ({
      path: 'E:/data/chats/new',
      name: 'new',
      pinned: false,
      createdAt: 9,
      chat: true,
    }),
    'thread.start': () => ({ threadId: 'th-new' }),
    'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({ title: 'Named', applied: true }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
  }
  const resolver: TestRequestResolver = (method, params) => {
    methods[method].params.parse(params)
    const answer = answers[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects,
    roster,
    emit: (m) => out.push(m),
    kept: kept(),
  })
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { service, asked }
}

const setup = { agent: 'codex', model: '', effort: '', mode: 'auto' as const }
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

async function send(cwd: string, where?: ChatWhere) {
  const { service, asked } = engine()
  service.handle({ type: 'chat.watch' })
  await wait()
  service.handle({
    type: 'chat.send',
    chat: 'ui-1',
    parts: [{ text: 'Build it' }],
    setup,
    cwd,
    ...(where ? { where } : {}),
  })
  await wait()
  return { service, start: asked('thread.start') }
}

describe('where a new chat starts', () => {
  it('in a private checkout, from the branch picked for it', async () => {
    const { start } = await send('E:/work/app', { isolate: true, base: 'feature/x' })
    expect(start).toEqual([
      {
        provider: 'codex',
        workspacePath: 'E:/work/app',
        approval: 'auto',
        isolate: true,
        baseRef: 'feature/x',
      },
    ])
  })

  it('in a private checkout from where the folder is, with no base', async () => {
    const { start } = await send('E:/work/app', { isolate: true })
    expect(start[0]).toMatchObject({ isolate: true })
    expect(start[0]).not.toHaveProperty('baseRef')
  })

  it('in the folder itself when nothing else is asked for', async () => {
    const { start } = await send('E:/work/app')
    expect(start[0]).not.toHaveProperty('isolate')
    expect(start[0]).not.toHaveProperty('baseRef')
  })

  it('never in a private checkout without a folder of its own', async () => {
    const { start } = await send('', { isolate: true, base: 'main' })
    expect(start[0]).toMatchObject({ workspacePath: 'E:/data/chats/new' })
    expect(start[0]).not.toHaveProperty('isolate')
  })

  it('the git half knows the new chat by the server’s id once it’s made', async () => {
    const { service } = await send('E:/work/app', { isolate: true })
    expect(service.threadOf('ui-1')).toBe('th-new')
  })
})
