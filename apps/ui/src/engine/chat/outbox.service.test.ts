// Integration tests for S024, S026, and S034 against createChatService + keptOutbox + keptFailedStarts.
import { methods } from '@harness/contracts'
import type { ChatItem, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConnection } from '../core/connection'
import type { DomainEvent, MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore, Source } from '../core/types'
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { OUTBOX_KEY } from './outbox'
import { createChatService, FLUSH_MS } from './service'

type Projects = ResultOf<'projects.list'>['projects']
type Session = Projects[number]['sessions'][number]

const session = (over: Partial<Session> & { id: string }): Session => ({
  provider: 'codex',
  title: 'Chat',
  status: 'idle',
  running: false,
  unread: false,
  pinned: false,
  createdAt: 10,
  lastActiveAt: 20,
  ...over,
})

const PROJECTS: Projects = [
  {
    path: 'E:/work/app',
    name: 'app',
    pinned: false,
    createdAt: 1,
    sessions: [session({ id: 'th-1', title: 'Main chat' })],
  },
]

const SOURCES: Source[] = [
  {
    id: 'codex',
    ref: { provider: 'codex' },
    name: 'Codex',
    installed: true,
    auth: 'authenticated',
    capabilities: {
      steer: true,
      fork: false,
      interrupt: true,
      reasoningItems: true,
      approvals: true,
      images: true,
    },
    models: [],
    modelsState: 'ready',
  },
  {
    id: 'claude-code',
    ref: { provider: 'claude-code' },
    name: 'Claude Code',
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

function memoryKept(): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(over: Answers = {}, kept = memoryKept()) {
  const answers: Answers = {
    'projects.list': () => ({ projects: PROJECTS }),
    'projects.createChatFolder': () => ({
      path: 'E:/data/chats/new',
      name: 'new',
      pinned: false,
      createdAt: 9,
      chat: true,
    }),
    'projects.remove': () => ({}),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({ title: 'Named', applied: true }),
    ...over,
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
    kept,
  })
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((m): m is Extract<HostMessage, { type: T }> => m.type === type)
  const asked = (method: MethodName) =>
    transport.requests.filter((r) => r.method === method).map((r) => r.params)
  return { service, transport, out, of, asked, kept }
}

const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const started = (id = 't1'): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th-1', status: 'running', createdAt: 1000 },
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('S024: offline sends persist and reconcile safely on restart', () => {
  it('persists an unsent message while disconnected and hands it back on restart without auto-sending', async () => {
    const first = engine({
      'thread.sendTurn': () => new Promise(() => {}),
    })
    await wait()
    first.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    first.transport.emitState('reconnecting')
    first.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'dont lose me while offline' }],
      setup,
    })
    await wait(FLUSH_MS)

    // Persisted immediately in storage, and marked waiting while disconnected.
    expect(JSON.parse(first.kept.all.get(OUTBOX_KEY) ?? '[]')).toHaveLength(1)
    const shown = first.of('chat.events').flatMap((e) => e.events)
    expect(
      shown.some((ev) => 'item' in ev && ev.item.kind === 'user' && ev.item.queued === true),
    ).toBe(true)

    // App quits and restarts before the 240s timeout.
    const second = engine(
      {
        'thread.sendTurn': () => ({ queued: false, turnId: 'never' }),
      },
      first.kept,
    )
    second.service.handle({ type: 'chat.watch' })
    await wait(FLUSH_MS)

    // Never auto-sends; reconciles against history + queue and hands back to th-1's box.
    expect(second.asked('thread.sendTurn')).toEqual([])
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({
        chat: 'th-1',
        parts: [{ text: 'dont lose me while offline' }],
      }),
    ])
    expect(JSON.parse(first.kept.all.get(OUTBOX_KEY) ?? '[]')).toEqual([])
  })

  it('does not offer duplicate recovery if the server already has the submission in history or queue', async () => {
    const first = engine({
      'thread.sendTurn': () => new Promise(() => {}),
    })
    await wait()
    first.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'already arrived' }],
      setup,
    })
    await wait(FLUSH_MS)
    const [saved] = JSON.parse(first.kept.all.get(OUTBOX_KEY) ?? '[]') as { id: string }[]
    expect(saved?.id).toBeTruthy()

    const second = engine(
      {
        'thread.queue': () => ({
          items: [
            {
              id: saved!.id,
              text: 'already arrived',
              attachments: [],
              createdAt: 100,
            },
          ],
          canSteer: false,
        }),
      },
      first.kept,
    )
    second.service.handle({ type: 'chat.watch' })
    await wait(FLUSH_MS)

    expect(second.of('chat.draft')).toEqual([])
    expect(JSON.parse(first.kept.all.get(OUTBOX_KEY) ?? '[]')).toEqual([])
  })

  it('keeps an unstarted new chat across reload instead of marking it missing', async () => {
    const first = engine({
      'thread.start': () => new Promise(() => {}),
    })
    first.service.handle({ type: 'chat.watch' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'ui-offline',
      parts: [{ text: 'fresh prompt' }],
      setup,
      cwd: 'E:/work/app',
      where: { isolate: true, base: 'release/1' },
      account: 'work',
    })
    await wait(FLUSH_MS)

    // Restart while thread.start never returned.
    const second = engine(
      {
        'thread.start': () => ({ threadId: 'th-retried' }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      first.kept,
    )
    second.service.handle({ type: 'chat.watch' })
    second.service.handle({ type: 'chat.open', chat: 'ui-offline' })
    await wait(FLUSH_MS)

    expect(second.of('chat.history').some((h) => h.missing)).toBe(false)
    expect(
      second
        .of('chat.list')
        .at(-1)
        ?.chats.find((c) => c.id === 'ui-offline'),
    ).toMatchObject({ state: 'failed', title: 'fresh prompt' })
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({
        chat: 'ui-offline',
        parts: [{ text: 'fresh prompt' }],
      }),
    ])

    // Retrying preserves worktree + account options!
    second.service.handle({
      type: 'chat.send',
      chat: 'ui-offline',
      parts: [{ text: 'fresh prompt' }],
      setup,
      cwd: 'E:/work/app',
    })
    await wait(FLUSH_MS)
    expect(second.asked('thread.start')).toEqual([
      expect.objectContaining({
        workspacePath: 'E:/work/app',
        isolate: true,
        baseRef: 'release/1',
        accountId: 'work',
      }),
    ])
  })
})

describe('S026: pending messages waiting to move survive reload and support local controls', () => {
  const running = {
    'thread.history': () => ({
      events: [{ seq: 1, event: started() }],
      running: true,
      page: { olderCursor: null, snapshotSeq: 1 },
    }),
  }

  it('persists chained messages waiting for a move and recovers both on restart', async () => {
    const first = engine({
      ...running,
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    await wait()
    first.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'first move msg' }],
      setup: claude,
    })
    first.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'second chained msg' }],
      setup: claude,
    })
    await wait(FLUSH_MS)

    const second = engine({}, first.kept)
    second.service.handle({ type: 'chat.watch' })
    await wait(FLUSH_MS)

    expect(second.of('chat.draft').map((d) => [d.chat, d.parts])).toEqual([
      ['th-1', [{ text: 'first move msg' }]],
      ['th-1', [{ text: 'second chained msg' }]],
    ])
  })

  it('cancels both chained and active waiting-to-move messages locally without server errors', async () => {
    const { service, transport, of, asked } = engine({
      ...running,
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
      'thread.deleteQueuedTurn': () => {
        throw new Error('That queued prompt already started or was removed.')
      },
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'one' }], setup: claude })
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'two' }], setup: claude })
    await wait(FLUSH_MS)

    const ids = of('chat.queue').at(-1)?.items ?? []
    expect(ids).toHaveLength(2)
    const [m1, m2] = ids

    // Cancel chained m2 first.
    service.handle({ type: 'chat.unqueue', id: 'u2', chat: 'th-1', item: m2! })
    await wait(FLUSH_MS)
    expect(of('chat.unqueued')).toContainEqual({ type: 'chat.unqueued', id: 'u2', ok: true })
    expect(of('chat.queue').at(-1)?.items).toEqual([m1])

    // Cancel active m1: clears move sign and cancels pending move!
    service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item: m1! })
    await wait(FLUSH_MS)
    expect(of('chat.unqueued')).toContainEqual({ type: 'chat.unqueued', id: 'u1', ok: true })
    expect(of('chat.queue').at(-1)?.items).toEqual([])
    expect(asked('thread.deleteQueuedTurn')).toEqual([])

    const lastItems: ChatItem[] = of('chat.history').at(-1)?.items ?? []
    expect(lastItems.some((i) => i.id === m1 || i.id === m2 || i.id.startsWith('move:'))).toBe(
      false,
    )

    // Turn ends: neither move nor send ever fires!
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      seq: 2,
    })
    await wait(FLUSH_MS)
    expect(asked('thread.changeProvider')).toEqual([])
    expect(asked('thread.sendTurn')).toEqual([])
  })

  it('supports Send now and Move up on chained pending messages (interrupts immediately and reorders)', async () => {
    const order: string[] = []
    const { service, transport, of } = engine({
      ...running,
      'thread.interrupt': () => (order.push('stop'), {}),
      'thread.changeProvider': () => (order.push('move'), {}),
      'thread.sendTurn': (params: { text: string }) => (
        order.push(`send:${params.text}`),
        { queued: false, turnId: 't2' }
      ),
    })
    await wait()
    service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait()
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'first' }], setup: claude })
    service.handle({ type: 'chat.send', chat: 'th-1', parts: [{ text: 'second' }], setup: claude })
    await wait(FLUSH_MS)

    const [m1, m2] = of('chat.queue').at(-1)!.items
    // Send now on the SECOND (chained) message interrupts immediately and promotes it!
    service.handle({ type: 'chat.queued', chat: 'th-1', item: m2! })
    await wait(FLUSH_MS)
    expect(order).toEqual(['stop'])
    expect(of('chat.queue').at(-1)?.items).toEqual([m2, m1])

    transport.emit('thread.event', {
      threadId: 'th-1',
      event: { type: 'turn.completed', turnId: 't1', status: 'interrupted' },
      seq: 2,
    })
    await wait(FLUSH_MS)
    expect(order).toEqual(['stop', 'move', 'send:second', 'send:first'])
  })
})

describe('S034 Report 1: failed new chat retains where, from, and account on same-session and post-restart retries', () => {
  it('preserves isolate, baseRef, continueFrom, and accountId across same-session retry and across restart', async () => {
    let attempts = 0
    const first = engine({
      'thread.start': () => {
        attempts += 1
        throw new Error('Claude Code not signed in.')
      },
    })
    first.service.handle({ type: 'chat.watch' })
    await wait()
    first.service.handle({
      type: 'chat.send',
      chat: 'ui-wt',
      parts: [{ text: 'work in isolation' }],
      setup,
      cwd: 'E:/work/app',
      where: { isolate: true, base: 'feat/base' },
      from: 'th-1',
      account: 'team-acct',
    })
    await wait(FLUSH_MS)
    expect(attempts).toBe(1)

    // Same-session retry still keeps from + account + where!
    first.service.handle({
      type: 'chat.send',
      chat: 'ui-wt',
      parts: [{ text: 'work in isolation' }],
      setup,
      cwd: 'E:/work/app',
    })
    await wait(FLUSH_MS)
    expect(first.asked('thread.start')).toEqual([
      {
        provider: 'codex',
        workspacePath: 'E:/work/app',
        approval: 'ask',
        isolate: true,
        baseRef: 'feat/base',
        continueFrom: 'th-1',
        accountId: 'team-acct',
      },
      {
        provider: 'codex',
        workspacePath: 'E:/work/app',
        approval: 'ask',
        isolate: true,
        baseRef: 'feat/base',
        continueFrom: 'th-1',
        accountId: 'team-acct',
      },
    ])

    // Quit and reopen app: fresh service on same kept storage!
    const second = engine(
      {
        'thread.start': () => ({ threadId: 'th-isolated' }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      first.kept,
    )
    second.service.handle({ type: 'chat.watch' })
    second.service.handle({ type: 'chat.open', chat: 'ui-wt' })
    await wait(FLUSH_MS)

    second.service.handle({
      type: 'chat.send',
      chat: 'ui-wt',
      parts: [{ text: 'work in isolation' }],
      setup,
      cwd: 'E:/work/app',
    })
    await wait(FLUSH_MS)

    expect(second.asked('thread.start')).toEqual([
      {
        provider: 'codex',
        workspacePath: 'E:/work/app',
        approval: 'ask',
        isolate: true,
        baseRef: 'feat/base',
        continueFrom: 'th-1',
        accountId: 'team-acct',
      },
    ])
  })
})

describe('Integrated cross-stream invariants (S033+S024, S031, S073/74/75+S030)', () => {
  it('cleans up outbox when a refused account move aborts Continue (S033 + S024)', async () => {
    const first = engine({
      'thread.queue': () => ({
        items: [{ id: 'q-held', text: 'held', attachments: [], createdAt: 10 }],
        canSteer: false,
        held: true,
      }),
      'thread.changeProvider': () =>
        Promise.reject(new Error('Send or remove the queued prompts before the chat moves.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 'never' }),
    })
    await wait()
    first.service.handle({ type: 'chat.open', chat: 'th-1' })
    await wait(FLUSH_MS)

    first.service.handle({ type: 'chat.setup', chat: 'th-1', setup: { account: 'work' } })
    first.service.handle({
      type: 'chat.send',
      chat: 'th-1',
      parts: [{ text: 'Continue where you left off.' }],
      setup,
    })
    await wait(FLUSH_MS)

    expect(first.asked('thread.sendTurn')).toEqual([])
    expect(first.of('chat.draft')).toHaveLength(1)
    expect(JSON.parse(first.kept.all.get(OUTBOX_KEY) ?? '[]')).toEqual([])

    // Restart must not emit a duplicate recovery draft.
    const second = engine({}, first.kept)
    second.service.handle({ type: 'chat.watch' })
    await wait(FLUSH_MS)
    expect(second.of('chat.draft')).toEqual([])
  })

  it('preserves projectless work folder on continuation & restart and surfaces earlierChanges notice (S031)', async () => {
    const projectless: Projects = [
      ...PROJECTS,
      {
        path: 'E:/data/chats/solo-1',
        name: 'solo-1',
        pinned: false,
        createdAt: 2,
        chat: true,
        sessions: [session({ id: 'th-solo', title: 'Solo' })],
      },
    ]
    const first = engine({
      'projects.list': () => ({ projects: projectless }),
      'thread.start': () => Promise.reject(new Error('rate limited')),
    })
    first.service.handle({ type: 'chat.watch' })
    await wait()

    first.service.handle({
      type: 'chat.send',
      chat: 'ui-solo-cont',
      parts: [{ text: 'carry on solo' }],
      setup,
      cwd: 'E:/data/chats/solo-1',
      from: 'th-solo',
    })
    await wait(FLUSH_MS)

    // Optimistic summary keeps cwd: '' and work: 'E:/data/chats/solo-1' (alone chat).
    expect(
      first
        .of('chat.list')
        .at(-1)
        ?.chats.find((c) => c.id === 'ui-solo-cont'),
    ).toMatchObject({ cwd: '', work: 'E:/data/chats/solo-1', state: 'failed' })

    // Restart restores startCwd from summary.work and retries in the same folder with continueFrom.
    const second = engine(
      {
        'projects.list': () => ({ projects: projectless }),
        'thread.start': () => ({
          threadId: 'th-solo-2',
          earlierChanges: { carried: false, keptIn: 'E:/data/chats/solo-1' },
        }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      first.kept,
    )
    second.service.handle({ type: 'chat.watch' })
    second.service.handle({ type: 'chat.open', chat: 'ui-solo-cont' })
    await wait(FLUSH_MS)

    second.service.handle({
      type: 'chat.send',
      chat: 'ui-solo-cont',
      parts: [{ text: 'carry on solo' }],
      setup,
      cwd: '',
    })
    await wait(FLUSH_MS)

    expect(second.asked('thread.start')).toEqual([
      expect.objectContaining({
        workspacePath: 'E:/data/chats/solo-1',
        continueFrom: 'th-solo',
      }),
    ])
    const notes = second
      .of('chat.events')
      .flatMap((e) => e.events)
      .filter((ev) => 'item' in ev && ev.item.kind === 'notice')
    expect(
      notes.some(
        (ev) =>
          'item' in ev &&
          ev.item.kind === 'notice' &&
          ev.item.text.includes('E:/data/chats/solo-1'),
      ),
    ).toBe(true)
  })

  it('paginates search across cursors, bumps sidebar activity time, and preserves command aliases (S073/74/75+S030)', async () => {
    const makeHit = (threadId: string, text: string) => ({
      projectPath: 'E:/work/app',
      projectName: 'app',
      threadId,
      threadTitle: threadId,
      turnId: 't1',
      provider: 'codex' as const,
      createdAt: 1,
      snippet: [{ text, highlighted: false }],
    })
    const { service, transport, of, asked } = engine({
      'search.sessions': (params: { cursor?: string }) =>
        params.cursor
          ? { results: [makeHit('th-2', 'second chat hit')], nextCursor: null }
          : {
              results: [
                makeHit('th-1', 'hit 1a'),
                makeHit('th-1', 'hit 1b'),
                makeHit('th-1', 'hit 1c'),
              ],
              nextCursor: 'page-2',
            },
      'commands.list': () => ({
        commands: [
          {
            name: 'code-review',
            description: 'Review code',
            source: 'builtin' as const,
            aliases: ['review'],
          },
        ],
        loading: false,
      }),
    })
    service.handle({ type: 'chat.watch' })
    await wait()

    // S073: follows nextCursor and puts distinct chats before repeats.
    service.handle({ type: 'chat.search', id: 's-1', query: 'needle' })
    await wait()
    expect(asked('search.sessions')).toHaveLength(2)
    expect(
      of('chat.found')
        .at(-1)
        ?.hits.map((h) => h.text),
    ).toEqual(['hit 1a', 'second chat hit', 'hit 1b', 'hit 1c'])

    // S074: live turn activity updates sidebar updated timestamp above stale session.lastActiveAt.
    const beforeUpdated =
      of('chat.list')
        .at(-1)
        ?.chats.find((c) => c.id === 'th-1')?.updated ?? 0
    vi.setSystemTime(new Date(beforeUpdated + 50_000))
    transport.emit('thread.event', {
      threadId: 'th-1',
      event: started('t-live'),
      seq: 1,
    })
    await wait()
    const afterUpdated =
      of('chat.list')
        .at(-1)
        ?.chats.find((c) => c.id === 'th-1')?.updated ?? 0
    expect(afterUpdated).toBeGreaterThan(beforeUpdated)

    // S075 + S030: explicit agent selects provider and preserves command aliases.
    service.handle({
      type: 'chat.commands',
      cwd: 'E:/work/app',
      agent: 'claude-code',
    } as never)
    await wait()
    expect(asked('commands.list')).toEqual([
      expect.objectContaining({ provider: 'claude-code', projectPath: 'E:/work/app' }),
    ])
    expect(of('chat.commands').at(-1)?.commands).toEqual([
      expect.objectContaining({ name: 'code-review', aliases: ['review'] }),
    ])
  })
})
