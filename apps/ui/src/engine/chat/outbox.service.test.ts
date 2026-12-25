// Integration tests for S024, S026, and S034 against createChatService + keptOutbox + keptFailedStarts.
import type { ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Kept, ServerProject } from '../core/types'
import {
  createChatHarness,
  makeProject,
  makeRoster,
  makeSession,
  makeSource,
  memoryKept,
  queuedItems,
  runningHistory,
  turnCompleted,
  turnStarted,
  type Answers,
} from './chat.test-support'
import { OUTBOX_KEY } from './outbox'
import { FLUSH_MS, HIDDEN_KEPT_MS } from './service'

const PROJECTS: ServerProject[] = [
  makeProject([
    makeSession({
      id: 'th-1',
      title: 'Main chat',
      unread: false,
      pinned: false,
      createdAt: 10,
      lastActiveAt: 20,
    }),
  ]),
]

const roster = makeRoster(
  [makeSource('codex', 'Codex', { steer: true }), makeSource('claude-code', 'Claude Code')],
  { source: 'codex', model: '' },
)

const setup = { agent: 'codex', model: '', effort: '', mode: 'ask' as const }
const claude = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const running = { 'thread.history': () => runningHistory() }
const outboxOf = (kept: Kept & { all: Map<string, string> }) =>
  JSON.parse(kept.all.get(OUTBOX_KEY) ?? '[]')

const leftover = {
  id: 'local:old',
  chat: 'th-deleted',
  parts: [{ text: 'of a chat that is gone' }],
  setup,
  at: 1_000,
}

const engine = (answers: Answers = {}, kept = memoryKept()) =>
  createChatHarness({
    roster,
    projects: PROJECTS,
    answers,
    kept,
    defaultSetup: setup,
  })

const openChat = async (answers: Answers = {}, kept = memoryKept()) => {
  const h = engine(answers, kept)
  await wait()
  h.open()
  await wait()
  return h
}

const restart = async (
  kept: Kept & { all: Map<string, string> },
  answers: Answers = {},
  openId?: string,
) => {
  const h = engine(answers, kept)
  h.watch()
  if (openId) h.open(openId)
  await wait(FLUSH_MS)
  return h
}

const chatInList = (h: ReturnType<typeof engine>, id: string) =>
  h
    .of('chat.list')
    .at(-1)
    ?.chats.find((c) => c.id === id)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('S024: offline sends persist and reconcile safely on restart', () => {
  it('persists an unsent message while disconnected and hands it back on restart without auto-sending', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.transport.emitState('reconnecting')
    first.send('dont lose me while offline')
    await wait(FLUSH_MS)

    expect(outboxOf(first.kept)).toHaveLength(1)
    const shown = first.of('chat.events').flatMap((e) => e.events)
    expect(
      shown.some((ev) => 'item' in ev && ev.item.kind === 'user' && ev.item.queued === true),
    ).toBe(true)

    const second = await restart(first.kept, {
      'thread.sendTurn': () => ({ queued: false, turnId: 'never' }),
    })

    expect(second.asked('thread.sendTurn')).toEqual([])
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'dont lose me while offline' }] }),
    ])
    expect(outboxOf(first.kept)).toEqual([])
  })

  it('does not offer duplicate recovery if the server already has the submission in history or queue', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('already arrived')
    await wait(FLUSH_MS)
    const [saved] = outboxOf(first.kept) as { id: string }[]
    expect(saved?.id).toBeTruthy()

    const second = await restart(first.kept, {
      'thread.queue': () => ({
        items: [{ id: saved!.id, text: 'already arrived', attachments: [], createdAt: 100 }],
        canSteer: false,
      }),
    })

    expect(second.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toEqual([])
  })

  it('leaves a message on its way alone when the side chat opens in its own window', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('on its way')
    await wait(FLUSH_MS)
    expect(outboxOf(first.kept)).toHaveLength(1)

    const side = createChatHarness({
      roster,
      projects: PROJECTS,
      kept: first.kept,
      defaultSetup: setup,
      recovers: false,
    })
    side.watch()
    side.open()
    await wait(FLUSH_MS)

    expect(side.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toEqual([
      expect.objectContaining({ parts: [{ text: 'on its way' }] }),
    ])
  })

  it('keeps a message of a chat hidden with its project until the chat is listed again', async () => {
    const first = await openChat({ 'thread.sendTurn': () => new Promise(() => {}) })
    first.send('dont lose me while hidden')
    await wait(FLUSH_MS)
    const starts = (projects: ServerProject[]) => {
      const h = createChatHarness({ roster, projects, kept: first.kept, defaultSetup: setup })
      h.watch()
      return h
    }

    const hidden = starts([])
    await wait(FLUSH_MS)
    expect(hidden.of('chat.draft')).toEqual([])
    expect(outboxOf(first.kept)).toHaveLength(1)

    const back = starts(PROJECTS)
    await wait(FLUSH_MS)
    expect(back.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'dont lose me while hidden' }] }),
    ])
    expect(outboxOf(first.kept)).toEqual([])

    first.kept.setItem(OUTBOX_KEY, JSON.stringify([{ ...leftover, thread: 'th-deleted' }]))
    vi.setSystemTime(leftover.at + HIDDEN_KEPT_MS + 1)
    starts(PROJECTS)
    await wait(FLUSH_MS)
    expect(outboxOf(first.kept)).toEqual([])
  })

  it('keeps an unstarted new chat across reload instead of marking it missing', async () => {
    const first = engine({ 'thread.start': () => new Promise(() => {}) })
    first.watch()
    await wait()
    first.send('fresh prompt', {
      chat: 'ui-offline',
      cwd: 'E:/work/app',
      where: { isolate: true, base: 'release/1' },
      account: 'work',
    })
    await wait(FLUSH_MS)

    const second = await restart(
      first.kept,
      {
        'thread.start': () => ({ threadId: 'th-retried' }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      'ui-offline',
    )

    expect(second.of('chat.history').some((h) => h.missing)).toBe(false)
    expect(chatInList(second, 'ui-offline')).toMatchObject({
      state: 'failed',
      title: 'fresh prompt',
    })
    expect(second.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'ui-offline', parts: [{ text: 'fresh prompt' }] }),
    ])

    second.send('fresh prompt', { chat: 'ui-offline', cwd: 'E:/work/app' })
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
  it('persists chained messages waiting for a move and recovers both on restart', async () => {
    const first = await openChat({
      ...running,
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    first.send('first move msg', { setup: claude })
    first.send('second chained msg', { setup: claude })
    await wait(FLUSH_MS)

    const second = await restart(first.kept)
    expect(second.of('chat.draft').map((d) => [d.chat, d.parts])).toEqual([
      ['th-1', [{ text: 'first move msg' }]],
      ['th-1', [{ text: 'second chained msg' }]],
    ])
  })

  it('cancels both chained and active waiting-to-move messages locally without server errors', async () => {
    const h = await openChat({
      ...running,
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
      'thread.deleteQueuedTurn': () => {
        throw new Error('That queued prompt already started or was removed.')
      },
    })
    h.send('one', { setup: claude })
    h.send('two', { setup: claude })
    await wait(FLUSH_MS)

    const ids = h.of('chat.queue').at(-1)?.items ?? []
    expect(ids).toHaveLength(2)
    const [m1, m2] = ids

    h.service.handle({ type: 'chat.unqueue', id: 'u2', chat: 'th-1', item: m2! })
    await wait(FLUSH_MS)
    expect(h.of('chat.unqueued')).toContainEqual({ type: 'chat.unqueued', id: 'u2', ok: true })
    expect(h.of('chat.queue').at(-1)?.items).toEqual([m1])

    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item: m1! })
    await wait(FLUSH_MS)
    expect(h.of('chat.unqueued')).toContainEqual({ type: 'chat.unqueued', id: 'u1', ok: true })
    expect(h.of('chat.queue').at(-1)?.items).toEqual([])
    expect(h.asked('thread.deleteQueuedTurn')).toEqual([])

    const lastItems: ChatItem[] = h.of('chat.history').at(-1)?.items ?? []
    expect(lastItems.some((i) => i.id === m1 || i.id === m2 || i.id.startsWith('move:'))).toBe(
      false,
    )

    h.pushEvent(turnCompleted(), 2)
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([])
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it('supports Send now and Move up on chained pending messages (interrupts immediately and reorders)', async () => {
    const order: string[] = []
    const h = await openChat({
      ...running,
      'thread.interrupt': () => (order.push('stop'), {}),
      'thread.changeProvider': () => (order.push('move'), {}),
      'thread.sendTurn': (p: { text: string }) => (
        order.push(`send:${p.text}`),
        { queued: false, turnId: 't2' }
      ),
    })
    h.send('first', { setup: claude })
    h.send('second', { setup: claude })
    await wait(FLUSH_MS)

    const [m1, m2] = h.of('chat.queue').at(-1)!.items
    h.service.handle({ type: 'chat.queued', chat: 'th-1', item: m2! })
    await wait(FLUSH_MS)
    expect(order).toEqual(['stop'])
    expect(h.of('chat.queue').at(-1)?.items).toEqual([m2, m1])

    h.pushEvent(turnCompleted('t1', 'interrupted'), 2)
    await wait(FLUSH_MS)
    expect(order).toEqual(['stop', 'move', 'send:second', 'send:first'])
  })
})

describe('S034 Report 1: failed new chat retains where, from, and account on same-session and post-restart retries', () => {
  it('preserves isolate, baseRef, continueFrom, and accountId across same-session retry and across restart', async () => {
    const expectedStart = {
      provider: 'codex',
      workspacePath: 'E:/work/app',
      approval: 'ask',
      isolate: true,
      baseRef: 'feat/base',
      continueFrom: 'th-1',
      accountId: 'team-acct',
    }
    let attempts = 0
    const first = engine({
      'thread.start': () => {
        attempts += 1
        throw new Error('Claude Code not signed in.')
      },
    })
    first.watch()
    await wait()
    first.send('work in isolation', {
      chat: 'ui-wt',
      cwd: 'E:/work/app',
      where: { isolate: true, base: 'feat/base' },
      from: 'th-1',
      account: 'team-acct',
    })
    await wait(FLUSH_MS)
    expect(attempts).toBe(1)

    first.send('work in isolation', { chat: 'ui-wt', cwd: 'E:/work/app' })
    await wait(FLUSH_MS)
    expect(first.asked('thread.start')).toEqual([expectedStart, expectedStart])

    const second = await restart(
      first.kept,
      {
        'thread.start': () => ({ threadId: 'th-isolated' }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      'ui-wt',
    )
    second.send('work in isolation', { chat: 'ui-wt', cwd: 'E:/work/app' })
    await wait(FLUSH_MS)
    expect(second.asked('thread.start')).toEqual([expectedStart])
  })
})

describe('Integrated cross-stream invariants (S033+S024, S031, S073/74/75+S030)', () => {
  it('cleans up outbox when a refused account move aborts Continue (S033 + S024)', async () => {
    const first = await openChat({
      'thread.queue': () => queuedItems('q-held', 'held'),
      'thread.changeProvider': () =>
        Promise.reject(new Error('Send or remove the queued prompts before the chat moves.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 'never' }),
    })
    await wait(FLUSH_MS)

    first.setSetup({ account: 'work' })
    first.send('Continue where you left off.')
    await wait(FLUSH_MS)

    expect(first.asked('thread.sendTurn')).toEqual([])
    expect(first.of('chat.draft')).toHaveLength(1)
    expect(outboxOf(first.kept)).toEqual([])

    const second = await restart(first.kept)
    expect(second.of('chat.draft')).toEqual([])
  })

  it('preserves projectless work folder on continuation & restart and surfaces earlierChanges notice (S031)', async () => {
    const projectless: ServerProject[] = [
      ...PROJECTS,
      makeProject(
        [makeSession({ id: 'th-solo', title: 'Solo', createdAt: 10, lastActiveAt: 20 })],
        {
          path: 'E:/data/chats/solo-1',
          name: 'solo-1',
          createdAt: 2,
          chat: true,
        },
      ),
    ]
    const first = engine({
      'projects.list': () => ({ projects: projectless }),
      'thread.start': () => Promise.reject(new Error('rate limited')),
    })
    first.watch()
    await wait()

    first.send('carry on solo', {
      chat: 'ui-solo-cont',
      cwd: 'E:/data/chats/solo-1',
      from: 'th-solo',
    })
    await wait(FLUSH_MS)

    expect(chatInList(first, 'ui-solo-cont')).toMatchObject({
      cwd: '',
      work: 'E:/data/chats/solo-1',
      state: 'failed',
    })

    const second = await restart(
      first.kept,
      {
        'projects.list': () => ({ projects: projectless }),
        'thread.start': () => ({
          threadId: 'th-solo-2',
          earlierChanges: { carried: false, keptIn: 'E:/data/chats/solo-1' },
        }),
        'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
      },
      'ui-solo-cont',
    )

    second.send('carry on solo', { chat: 'ui-solo-cont', cwd: '' })
    await wait(FLUSH_MS)

    expect(second.asked('thread.start')).toEqual([
      expect.objectContaining({ workspacePath: 'E:/data/chats/solo-1', continueFrom: 'th-solo' }),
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
    const h = engine({
      'search.sessions': (p: { cursor?: string }) =>
        p.cursor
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
    h.watch()
    await wait()

    h.service.handle({ type: 'chat.search', id: 's-1', query: 'needle' })
    await wait()
    expect(h.asked('search.sessions')).toHaveLength(2)
    expect(
      h
        .of('chat.found')
        .at(-1)
        ?.hits.map((hit) => hit.text),
    ).toEqual(['hit 1a', 'second chat hit', 'hit 1b', 'hit 1c'])

    const beforeUpdated = chatInList(h, 'th-1')?.updated ?? 0
    vi.setSystemTime(new Date(beforeUpdated + 50_000))
    h.pushEvent(turnStarted('t-live'), 1)
    await wait()
    expect(chatInList(h, 'th-1')?.updated ?? 0).toBeGreaterThan(beforeUpdated)

    h.service.handle({ type: 'chat.commands', cwd: 'E:/work/app', agent: 'claude-code' } as never)
    await wait()
    expect(h.asked('commands.list')).toEqual([
      expect.objectContaining({ provider: 'claude-code', projectPath: 'E:/work/app' }),
    ])
    expect(h.of('chat.commands').at(-1)?.commands).toEqual([
      expect.objectContaining({ name: 'code-review', aliases: ['review'] }),
    ])
  })
})
