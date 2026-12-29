import type { ChatSetup } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { ResultOf } from '../core/dev'
import type { ServerProject, ServerSession } from '../core/types'
import {
  createChatHarness,
  deferred,
  emptyHistory,
  itemCompleted,
  makeModel,
  makeProject,
  makeRoster,
  makeSession,
  makeSource,
  queuedItems,
  runningHistory,
  turnCompleted,
  turnStarted,
  type Answers,
} from './chat.test-support'
import { FLUSH_MS } from './service'

const EFFORTS = ['low', 'medium', 'high']
const MINIMAL_CAPS = { reasoningItems: false, approvals: false, images: false }

const SOURCES = [
  makeSource('claude-code', 'Claude Code', { autoReview: true }, [
    makeModel('opus', 'Opus', true, EFFORTS),
    makeModel('sonnet', 'Sonnet', false, EFFORTS),
  ]),
  makeSource('codex', 'Codex', { steer: true }, [
    makeModel('gpt-5.5', 'GPT-5.5', true, EFFORTS),
    makeModel('gpt-5.4', 'GPT-5.4', false, EFFORTS),
  ]),
  makeSource('cursor', 'Cursor', MINIMAL_CAPS, [makeModel('grok-build', 'Grok Build', true)]),
  makeSource('pi', 'Pi', MINIMAL_CAPS, [makeModel('pi-fast', 'Pi Fast', true)]),
  makeSource('grok', 'Grok', { ...MINIMAL_CAPS, approvals: true }, [
    makeModel('grok-code', 'Grok Code', true),
  ]),
]

const roster = makeRoster(SOURCES, { source: 'claude-code', model: 'opus' })
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

const singleProject = (over: Partial<ServerSession>) => [
  makeProject([makeSession({ id: 'th-1', ...over })]),
]
const CLAUDE_PROJECTS = singleProject({ provider: 'claude-code', model: 'opus', lastActiveAt: 300 })
const CODEX_HIGH: ChatSetup = { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'ask' }
const CLAUDE_FULL: ChatSetup = {
  agent: 'claude-code',
  model: 'opus',
  effort: 'medium',
  mode: 'full',
}
const HELD_MOVE_ERROR = 'Send or remove the queued prompts before the chat moves.'

const harness = (answers: Answers = {}, projectsData?: ServerProject[]) =>
  createChatHarness({
    roster,
    projects: projectsData ?? CLAUDE_PROJECTS,
    defaults: {
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'ask' }),
      'backgroundModel.generateTitle': () => ({}),
    },
    answers,
    connect: true,
  })

const openReady = async (answers: Answers = {}, projectsData?: ServerProject[]) => {
  const h = harness(answers, projectsData)
  await wait()
  h.open()
  await wait(FLUSH_MS)
  return h
}

describe('S009: Ask first preserved through loading, start, refusal, and moves', () => {
  it.each([
    {
      label: 'Ask first',
      mode: 'ask' as const,
      settings: { model: 'opus', effort: 'medium', approval: 'full' as const },
    },
    {
      label: 'Auto',
      mode: 'auto' as const,
      settings: { model: 'opus', approval: 'full' as const },
    },
  ])(
    'preserves $label picked while loading a Full-access chat and ignores stale settings',
    async ({ mode, settings }) => {
      const history = deferred()
      const h = harness({
        'thread.history': () => history.promise,
        'thread.settings': () => settings,
        'thread.setApproval': () => ({}),
      })
      await wait()
      h.open()
      await wait()
      h.setSetup({ mode })
      expect(h.asked('thread.setApproval')).toEqual([])

      history.resolve(emptyHistory({ approval: 'full' }))
      await wait(FLUSH_MS)

      expect(h.asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: mode }])
      expect(h.latestInfo().setup?.mode).toBe(mode)
    },
  )

  it('tells an Ask pick made during a failed history read once, and keeps it on reopen', async () => {
    let fail = true
    let approval: 'ask' | 'full' = 'full'
    const h = harness({
      'thread.history': () =>
        fail ? Promise.reject(new Error('disk busy')) : emptyHistory({ approval }),
      'thread.settings': () => ({ model: 'opus', approval }),
      'thread.setApproval': () => ((approval = 'ask'), {}),
    })
    await wait()
    h.open()
    h.setSetup({ mode: 'ask' })
    await vi.waitFor(() => expect(h.asked('thread.setApproval')).toHaveLength(1))

    fail = false
    h.open()
    await wait(FLUSH_MS)

    expect(h.asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'ask' }])
    expect(h.latestInfo().setup?.mode).toBe('ask')
  })

  it('applies an Ask pick before the send when the history could not be read', async () => {
    const order: string[] = []
    const h = harness({
      'thread.history': () => Promise.reject(new Error('disk busy')),
      'thread.settings': () => Promise.reject(new Error('disk busy')),
      'thread.setApproval': (p: { approval: string }) => (
        order.push(`setApproval:${p.approval}`),
        {}
      ),
      'thread.sendTurn': () => (order.push('sendTurn'), { queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    h.setSetup({ mode: 'ask' })
    await wait(FLUSH_MS)
    h.send('go on')
    await wait(FLUSH_MS)
    expect(order).toEqual(['setApproval:ask', 'sendTurn'])
  })

  it('shows and changes the real access of a chat whose history could not be read', async () => {
    const h = harness({
      'thread.history': () => Promise.reject(new Error('disk busy')),
      'thread.settings': () => ({ model: 'opus', approval: 'full' }),
      'thread.setApproval': () => ({}),
    })
    await wait()
    h.open()
    // Said after the history that could not be read, on its own turn.
    await vi.waitFor(() => expect(h.latestInfo().setup?.mode).toBe('full'))
    h.setSetup({ mode: 'ask' })
    await vi.waitFor(() =>
      expect(h.asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'ask' }]),
    )
  })

  it('tells the server what was picked while a history was read that then failed', async () => {
    const history = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.settings': () => ({ model: 'opus', approval: 'full' }),
      'thread.setApproval': () => ({}),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ mode: 'ask' })
    history.reject(new Error('disk busy'))
    await vi.waitFor(() =>
      expect(h.asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'ask' }]),
    )
  })

  it('lets the last pick win when the first was made over a history that could not be read', async () => {
    const history = deferred()
    const settings = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.settings': () => settings.promise,
      'thread.setApproval': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ mode: 'full' })
    history.reject(new Error('disk busy'))
    await vi.waitFor(() => expect(h.of('chat.history')).not.toHaveLength(0))
    h.setSetup({ mode: 'ask' })
    settings.resolve({ model: 'opus', approval: 'ask' })
    h.send('go on')
    await vi.waitFor(() => expect(h.asked('thread.sendTurn')).toHaveLength(1))
    expect(h.asked('thread.setApproval').at(-1)).toEqual({ threadId: 'th-1', approval: 'ask' })
  })

  it('holds a message back when every change from full access was refused', async () => {
    const change = deferred()
    const h = await openReady({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': () => change.promise,
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    h.setSetup({ mode: 'ask' })
    h.setSetup({ mode: 'auto' })
    h.send('go on')
    await wait()
    change.reject(new Error('not allowed now'))
    await vi.waitFor(() => expect(h.of('chat.draft')).toHaveLength(1))
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it.each([
    { from: 'full' as const, to: 'ask' as const, sent: 0 },
    { from: 'auto-review' as const, to: 'auto' as const, sent: 0 },
    { from: 'ask' as const, to: 'full' as const, sent: 1 },
  ])('a refused change from $from to $to sends $sent of what was written after it', async (c) => {
    const change = deferred()
    const h = await openReady({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: c.from }),
      'thread.setApproval': () => change.promise,
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    h.setSetup({ mode: c.to })
    h.send('go on')
    await wait()
    change.reject(new Error('not allowed now'))
    await wait(FLUSH_MS)
    expect(h.asked('thread.sendTurn')).toHaveLength(c.sent)
    expect(h.of('chat.draft')).toHaveLength(1 - c.sent)
  })

  it('hands back every message written after a pick during loading that is refused', async () => {
    const history = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': () => Promise.reject(new Error('Stop the running turn first.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ mode: 'ask' })
    h.setSetup({ mode: 'ask' })
    h.send('one')
    h.send('two')
    history.resolve(emptyHistory({ approval: 'full' }))
    await vi.waitFor(() => expect(h.of('chat.draft')).toHaveLength(2))
    expect(h.asked('thread.sendTurn')).toEqual([])
    // What is written after that goes with the access the chat still has, as the box shows.
    h.send('three')
    await vi.waitFor(() => expect(h.asked('thread.sendTurn')).toHaveLength(1))
  })

  it('hands back every message written after an account picked during loading that is refused', async () => {
    const history = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.changeProvider': () => Promise.reject(new Error(HELD_MOVE_ERROR)),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ account: 'work' })
    h.send('one')
    h.send('two')
    history.resolve(emptyHistory({ approval: 'ask' }))
    await vi.waitFor(() => expect(h.of('chat.draft')).toHaveLength(2))
    expect(h.asked('thread.sendTurn')).toEqual([])
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
  })

  it('sends a message behind an account picked during loading, which waits for the turn', async () => {
    const history = deferred()
    const order: string[] = []
    const h = harness({
      'thread.history': () => history.promise,
      'thread.changeProvider': (p: { accountId?: string; when?: string }) => (
        order.push(`move:${p.accountId}:${p.when}`),
        { waiting: true }
      ),
      'thread.sendTurn': (p: { text: string }) => (
        order.push(`send:${p.text}`),
        { queued: true, queuedTurn: { id: 'q1', text: p.text, attachments: [], createdAt: 1 } }
      ),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ account: 'work' })
    h.send('one')
    history.resolve(runningHistory())
    await vi.waitFor(() => expect(order).toEqual(['move:work:afterTurn', 'send:one']))
    expect(h.of('chat.draft')).toEqual([])
  })

  it('does not hand back a message that was taken back while the log was read', async () => {
    const history = deferred()
    const h = harness({ 'thread.history': () => history.promise })
    await wait()
    h.open()
    await wait()
    h.setSetup({ account: 'work' })
    const made = vi.spyOn(crypto, 'randomUUID')
    h.send('one')
    const item = `local:${made.mock.results[0]!.value}`
    made.mockRestore()
    await wait()
    h.service.handle({ type: 'chat.unqueue', id: 'u1', chat: 'th-1', item })
    expect(h.of('chat.unqueued')).toEqual([{ type: 'chat.unqueued', id: 'u1', ok: true }])
    history.resolve(runningHistory())
    await wait(FLUSH_MS * 4)
    expect(h.of('chat.draft')).toEqual([])
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it('hands back every message written before a second account picked during loading', async () => {
    const history = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.changeProvider': () => Promise.reject(new Error(HELD_MOVE_ERROR)),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ account: 'work' })
    h.send('one')
    h.send('two')
    h.setSetup({ account: 'other' })
    history.resolve(emptyHistory({ approval: 'ask' }))
    await vi.waitFor(() => expect(h.of('chat.draft')).toHaveLength(2))
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it('hands back a message behind two accounts picked during loading when the move is refused', async () => {
    const history = deferred()
    const move = deferred()
    const h = harness({
      'thread.history': () => history.promise,
      'thread.changeProvider': () => move.promise,
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.open()
    await wait()
    h.setSetup({ account: 'work' })
    h.setSetup({ account: 'other' })
    history.resolve(emptyHistory({ approval: 'ask' }))
    await vi.waitFor(() => expect(h.asked('thread.changeProvider')).toHaveLength(1))
    h.send('one')
    await wait()
    move.reject(new Error(HELD_MOVE_ERROR))
    await vi.waitFor(() => expect(h.of('chat.draft')).toHaveLength(1))
    expect(h.asked('thread.sendTurn')).toEqual([])
  })

  it('applies Ask picked while thread.start is in flight before sendTurn, and preserves it on failure', async () => {
    const starts = [deferred(), deferred()]
    let attempt = 0
    const h = harness({
      'thread.start': () => starts[attempt++]!.promise,
      'thread.setApproval': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })
    await wait()
    h.send('hello', { chat: 'ui-new', setup: CLAUDE_FULL, cwd: '' })
    await wait()
    h.setSetup({ mode: 'ask', model: 'sonnet' }, 'ui-new')
    starts[0]!.reject(new Error('start refused'))
    await wait(FLUSH_MS)

    h.send('hello again', { chat: 'ui-new', setup: CLAUDE_FULL, cwd: '' })
    await wait()
    expect(h.asked('thread.start')[1]).toMatchObject({ approval: 'ask', model: 'sonnet' })

    starts[1]!.resolve({ threadId: 'th-new-1' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.sendTurn')[0]).toMatchObject({ threadId: 'th-new-1', model: 'sonnet' })
  })

  it('applies Ask first picked while thread.start is in flight before the first sendTurn runs', async () => {
    const start = deferred()
    const order: string[] = []
    const h = harness({
      'thread.start': () => (order.push('start'), start.promise),
      'thread.setApproval': (p: { approval: string }) => (
        order.push(`setApproval:${p.approval}`),
        {}
      ),
      'thread.sendTurn': () => (order.push('sendTurn'), { queued: false, turnId: 't1' }),
    })
    await wait()
    h.send('hi', { chat: 'ui-new2', setup: CLAUDE_FULL, cwd: '' })
    await wait()
    h.setSetup({ mode: 'ask' }, 'ui-new2')
    start.resolve({ threadId: 'th-new-2' })
    await wait(FLUSH_MS)
    expect(order).toEqual(['start', 'setApproval:ask', 'sendTurn'])
  })

  it('flushes optimistic and reverted setup separately on fast refusal (< FLUSH_MS)', async () => {
    const h = await openReady({
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': () => Promise.reject(new Error('not allowed now')),
    })
    const beforeCount = h.setupHistory().length

    h.setSetup({ mode: 'auto' })
    await wait(FLUSH_MS)

    expect(
      h
        .setupHistory()
        .slice(beforeCount)
        .map((s) => s.mode),
    ).toEqual(['auto', 'full'])
    expect(h.latestInfo().setup?.mode).toBe('full')
  })

  it('sends explicit Ask reduction immediately without blocking behind a waiting cross-agent move', async () => {
    const order: string[] = []
    const h = await openReady({
      'thread.history': () => runningHistory('t1', { approval: 'full' }),
      'thread.settings': () => ({ model: 'opus', effort: 'medium', approval: 'full' }),
      'thread.setApproval': (p: { approval: string }) => (
        order.push(`setApproval:${p.approval}`),
        {}
      ),
      'thread.changeProvider': (p: { provider: string; approval?: string }) => (
        order.push(`changeProvider:${p.provider}:${p.approval}`),
        {}
      ),
      'thread.sendTurn': () => (order.push('sendTurn'), { queued: false, turnId: 't2' }),
    })

    const codexFull: ChatSetup = { ...CODEX_HIGH, mode: 'full' }
    h.setSetup(codexFull)
    h.send('build it', { setup: codexFull })
    await wait()

    h.setSetup({ mode: 'ask' })
    await wait()
    expect(order).toEqual(['setApproval:ask'])

    h.pushEvent(turnCompleted(), 2)
    await wait(FLUSH_MS)
    expect(order).toEqual(['setApproval:ask', 'changeProvider:codex:ask', 'sendTurn'])
    expect(h.asked('thread.changeProvider')[0]).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.5',
      approval: 'ask',
    })
  })
})

describe('S010: Picking Cursor or Pi never loosens the current agent from Ask first', () => {
  it('holds Cursor/Pi auto mode on the pending move and restores Ask first when picking back', async () => {
    const h = await openReady({
      'thread.history': () => runningHistory('t1', { approval: 'ask' }),
      'thread.setApproval': () => ({}),
      'thread.setSettings': () => ({}),
    })
    expect(h.latestInfo().setup).toMatchObject({ agent: 'claude-code', mode: 'ask' })

    const steps: Array<{
      run: () => void
      expectSetup?: Partial<ChatSetup>
      checkSettings?: boolean
    }> = [
      {
        run: () => h.setSetup({ agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' }),
        expectSetup: { agent: 'cursor', model: 'grok-build', mode: 'auto' },
        checkSettings: true,
      },
      {
        run: () => h.pushSettings({ model: 'opus', effort: 'medium', approval: 'ask' }),
        expectSetup: { agent: 'cursor', model: 'grok-build', mode: 'auto' },
      },
      {
        run: () => h.setSetup({ agent: 'codex', model: 'gpt-5.5', effort: 'medium', mode: 'auto' }),
        expectSetup: { agent: 'codex', model: 'gpt-5.5', mode: 'ask' },
      },
      {
        run: () => h.setSetup({ agent: 'pi', model: 'pi-fast', effort: '', mode: 'auto' }),
      },
      {
        run: () =>
          h.setSetup({ agent: 'claude-code', model: 'opus', effort: 'medium', mode: 'auto' }),
        expectSetup: { agent: 'claude-code', model: 'opus', mode: 'ask' },
      },
    ]

    for (const step of steps) {
      step.run()
      await wait(FLUSH_MS)
      expect(h.asked('thread.setApproval')).toEqual([])
      if (step.checkSettings) expect(h.asked('thread.setSettings')).toEqual([])
      if (step.expectSetup) expect(h.latestInfo().setup).toMatchObject(step.expectSetup)
    }
  })

  it('keeps Ask first when picking Grok, and passes auto only when actually moving to Cursor', async () => {
    const h = await openReady({
      'thread.setApproval': () => ({}),
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    })

    h.setSetup({ agent: 'grok', model: 'grok-code', effort: '', mode: 'ask' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.setApproval')).toEqual([])
    expect(h.latestInfo().setup).toMatchObject({ agent: 'grok', mode: 'ask' })

    h.setSetup({ agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.setApproval')).toEqual([])

    h.send('run on cursor')
    await wait(FLUSH_MS)
    expect(h.asked('thread.setApproval')).toEqual([])
    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'cursor',
        model: 'grok-build',
        approval: 'auto',
      }),
    ])
  })
})

describe('S033: Continue on other account never sends on the full account when move fails', () => {
  it('aborts Continue and hands it back when changeProvider is refused due to a held queue', async () => {
    const h = await openReady({
      'thread.queue': () => queuedItems('q-1', 'held follow-up'),
      'thread.changeProvider': () => Promise.reject(new Error(HELD_MOVE_ERROR)),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.setSetup({ account: 'work' })
    h.send('Continue where you left off.')
    await wait(FLUSH_MS)

    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toEqual([])
    expect(h.of('chat.draft')).toEqual([
      expect.objectContaining({ chat: 'th-1', parts: [{ text: 'Continue where you left off.' }] }),
    ])
    expect(h.latestInfo().account).toBe('default')

    h.send('normal message')
    await wait(FLUSH_MS)
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })

  it('sends Continue on the new account when changeProvider succeeds', async () => {
    const order: string[] = []
    const h = await openReady({
      'thread.changeProvider': (p: { accountId?: string }) => (
        order.push(`move:${p.accountId}`),
        {}
      ),
      'thread.sendTurn': (p: { text: string }) => (
        order.push(`send:${p.text}`),
        { queued: false, turnId: 't2' }
      ),
    })

    h.setSetup({ account: 'work' })
    h.send('Continue where you left off.')
    await wait(FLUSH_MS)

    expect(order).toEqual(['move:work', 'send:Continue where you left off.'])
    expect(h.latestInfo().account).toBe('work')
  })
})

describe('another account picked for an open chat', () => {
  const WORKING = { 'thread.history': () => runningHistory() }
  const settings = { model: 'opus', effort: 'medium', approval: 'ask' as const }
  const moved = (accountId?: string) =>
    itemCompleted({
      id: `n-${accountId ?? 'default'}`,
      turnId: '',
      type: 'notice',
      createdAt: 500,
      notice: {
        kind: 'provider',
        provider: 'claude-code',
        ...(accountId ? { accountId } : {}),
        accountOnly: true,
      },
    })

  it('waits for the turn under way, shown at once, and is there when the server moved it', async () => {
    const h = await openReady({ ...WORKING, 'thread.changeProvider': () => ({ waiting: true }) })
    h.setSetup({ account: 'work' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ accountId: 'work', when: 'afterTurn' }),
    ])
    h.pushSettings({ ...settings, nextAccountId: 'work' })
    await wait(FLUSH_MS)
    expect(h.latestInfo()).toMatchObject({ account: 'default', nextAccount: 'work' })

    h.pushEvent(turnCompleted('t1'), 5)
    h.pushEvent(moved('work'), 6)
    h.pushSettings(settings)
    await wait(FLUSH_MS)
    expect(h.latestInfo()).toMatchObject({ account: 'work', nextAccount: null })
    // One line, which leaves the account's name to the window.
    const lines = h
      .of('chat.events')
      .flatMap(({ events }) => events.flatMap((one) => ('item' in one ? [one.item] : [])))
      .filter((one) => one.kind === 'notice')
    expect(lines).toEqual([
      {
        id: 'n-work',
        kind: 'notice',
        text: 'Switched account',
        account: { agent: 'claude-code', id: 'work' },
      },
    ])
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
  })

  it('stops the turn for it only where that was asked', async () => {
    const h = await openReady({ ...WORKING, 'thread.changeProvider': () => ({ waiting: true }) })
    h.setSetup({ account: 'work' })
    await wait(FLUSH_MS)
    h.pushSettings({ ...settings, nextAccountId: 'work' })
    // The same one again asks nothing new.
    h.setSetup({ account: 'work' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    h.setSetup({ account: 'work', accountWhen: 'now' })
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ accountId: 'work', when: 'afterTurn' }),
      expect.objectContaining({ accountId: 'work', when: 'stop' }),
    ])
  })

  it('is taken back by the account the chat is on', async () => {
    const h = await openReady({
      ...WORKING,
      'thread.changeProvider': (p: { accountId?: string }) =>
        p.accountId === 'work' ? { waiting: true } : {},
    })
    h.setSetup({ account: 'work' })
    await wait(FLUSH_MS)
    h.pushSettings({ ...settings, nextAccountId: 'work' })
    h.setSetup({ account: 'default' })
    await wait(FLUSH_MS)
    h.pushSettings(settings)
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ accountId: 'work' }),
      expect.objectContaining({ accountId: 'default' }),
    ])
    expect(h.latestInfo()).toMatchObject({ account: 'default', nextAccount: null })
  })

  it('shows the chat’s own account again when the server refuses it, and says why', async () => {
    const h = await openReady({
      'thread.changeProvider': () => Promise.reject(new Error('That account is signed out.')),
    })
    h.setSetup({ account: 'work' })
    await wait(FLUSH_MS)
    expect(h.latestInfo()).toMatchObject({ account: 'default', nextAccount: null })
    expect(JSON.stringify(h.of('chat.events'))).toContain('That account is signed out.')
  })

  it('still shows a pick that waited when the app was closed', async () => {
    const h = await openReady({
      'thread.settings': () => ({ ...settings, nextAccountId: 'work' }),
    })
    expect(h.latestInfo()).toMatchObject({ account: 'default', nextAccount: 'work' })
  })

  it('shows a pick made in another window while this one had no connection', async () => {
    let now: ResultOf<'thread.settings'> = settings
    const h = await openReady({ 'thread.settings': () => now })
    h.transport.emitState('reconnecting')
    now = { ...settings, nextAccountId: 'work' }
    h.transport.emitState('open')
    await wait(FLUSH_MS)
    expect(h.latestInfo()).toMatchObject({ account: 'default', nextAccount: 'work' })
  })
})

describe('S035: Pending cross-agent move stays intact for PlanCard, remounts, and queued turns', () => {
  it('reports pending agent+model+effort in info.setup so PlanCard Build moves and keeps model', async () => {
    const h = await openReady({
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.setSetup({ plan: true })
    h.setSetup(CODEX_HIGH)
    await wait(FLUSH_MS)

    expect(h.latestInfo().setup).toEqual({ ...CODEX_HIGH, plan: true })

    const buildSetup = { ...h.latestInfo().setup!, plan: false }
    h.setSetup({ plan: false })
    h.send('Go ahead and build the plan.', { setup: buildSetup })
    await wait(FLUSH_MS)

    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'high',
        approval: 'ask',
      }),
    ])
    expect(h.asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ threadId: 'th-1', model: 'gpt-5.5', effort: 'high' }),
    ])
  })

  it('waits for running turn AND unheld queued prompts before moving, and never hangs on held queues', async () => {
    const order: string[] = []
    const h = await openReady({
      'thread.history': () => runningHistory('t1'),
      'thread.queue': () => queuedItems('q-a', 'A', false),
      'thread.changeProvider': () => (order.push('move'), {}),
      'thread.sendTurn': (p: { text: string }) => (
        order.push(`send:${p.text}`),
        { queued: false, turnId: 't3' }
      ),
    })

    h.send('B', { setup: CODEX_HIGH })
    await wait()
    expect(order).toEqual([])

    h.pushEvent(turnCompleted('t1'), 2)
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([])

    h.transport.emit('thread.queue', { threadId: 'th-1', items: [], canSteer: false, held: false })
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([])

    h.pushEvent(turnStarted('t2'), 3)
    await wait()
    expect(h.asked('thread.changeProvider')).toEqual([])

    h.pushEvent(turnCompleted('t2'), 4)
    await wait(FLUSH_MS)
    expect(order).toEqual(['move', 'send:B'])
  })

  it('retries cleanly when changeProvider hits a transient dequeue gap before turn.started', async () => {
    let attempts = 0
    let serverRunning = true
    const h = await openReady({
      'thread.history': (p: { afterSeq?: number }) =>
        p.afterSeq !== undefined ? { events: [], running: serverRunning } : emptyHistory(),
      'thread.changeProvider': () =>
        ++attempts === 1
          ? Promise.reject(
              new Error('Wait for the current turn to finish, or stop it, before the chat moves.'),
            )
          : {},
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.send('B', { setup: { ...CODEX_HIGH, effort: '' } })
    await wait(20)
    expect(attempts).toBe(1)

    h.pushEvent(turnStarted('t1'), 1)
    serverRunning = false
    h.pushEvent(turnCompleted('t1'), 2)
    await wait(FLUSH_MS)

    expect(attempts).toBe(2)
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })

  it('refuses a cross-agent move immediately without hanging when the server queue is held', async () => {
    const h = await openReady({
      'thread.queue': () => queuedItems('q-held', 'held'),
      'thread.changeProvider': () => Promise.reject(new Error(HELD_MOVE_ERROR)),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.send('move now', { setup: { ...CODEX_HIGH, effort: '' } })
    await wait(FLUSH_MS)

    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toEqual([])
    expect(h.of('chat.draft')).toHaveLength(1)
  })

  it('keeps a pending cross-agent move when a send omits setup.agent', async () => {
    const h = await openReady({
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.setSetup(CODEX_HIGH)
    await wait()
    h.send('go', { setup: { agent: '', model: '', effort: '', mode: 'ask' } })
    await wait(FLUSH_MS)

    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({ provider: 'codex', model: 'gpt-5.5', effort: 'high' }),
    ])
    expect(h.asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ model: 'gpt-5.5', effort: 'high' }),
    ])
  })
})

describe('S036: Reconciles chat moved on another device (phone) and after lost move replies', () => {
  it('updates source, capabilities, account, and setup when phone moves chat to Claude Code', async () => {
    let currentProjects = singleProject({
      provider: 'codex',
      model: 'gpt-5.5',
      accountId: 'default',
      lastActiveAt: 300,
    })
    let currentSettings: ResultOf<'thread.settings'> = {
      model: 'gpt-5.5',
      effort: 'high',
      approval: 'ask',
    }
    const h = await openReady({
      'projects.list': () => ({ projects: currentProjects }),
      'thread.settings': () => currentSettings,
      'thread.changeProvider': () => Promise.reject(new Error('The chat already runs there.')),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })
    expect(h.latestInfo().setup).toMatchObject({ agent: 'codex', model: 'gpt-5.5', effort: 'high' })

    currentProjects = singleProject({
      provider: 'claude-code',
      model: 'opus',
      accountId: 'work',
      lastActiveAt: 400,
    })
    currentSettings = { model: 'opus', effort: 'medium', approval: 'ask' }
    await h.projects.refresh()
    await wait(FLUSH_MS)

    expect(h.latestInfo().setup).toMatchObject({
      agent: 'claude-code',
      model: 'opus',
      effort: 'medium',
    })
    expect(h.latestInfo().account).toBe('work')

    h.send('from Mac')
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([])
    expect(h.asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ threadId: 'th-1', model: 'opus', effort: 'medium' }),
    ])

    h.setSetup({ agent: 'cursor', model: 'grok-build', effort: '', mode: 'auto' })
    await wait()
    h.pushEvent(
      itemCompleted({
        id: 'n-phone',
        turnId: '',
        type: 'notice',
        createdAt: 500,
        notice: { kind: 'provider', provider: 'codex', model: 'gpt-5.4' },
      }),
      5,
    )
    await wait(FLUSH_MS)
    expect(h.latestInfo().setup).toMatchObject({
      agent: 'cursor',
      model: 'grok-build',
      mode: 'auto',
    })
  })

  it('reconciles source after a lost/indeterminate thread.changeProvider reply', async () => {
    let currentProjects = singleProject({ provider: 'codex', model: 'gpt-5.5', lastActiveAt: 300 })
    let currentSettings: ResultOf<'thread.settings'> = { model: 'gpt-5.5', approval: 'ask' }
    const h = await openReady({
      'projects.list': () => ({ projects: currentProjects }),
      'thread.settings': () => currentSettings,
      'thread.changeProvider': () => {
        currentSettings = { model: 'opus', approval: 'ask' }
        currentProjects = singleProject({
          provider: 'claude-code',
          model: 'opus',
          lastActiveAt: 350,
        })
        const lost = new Error('Request timed out')
        lost.name = 'IndeterminateRequestError'
        return Promise.reject(lost)
      },
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.send('first try', { setup: { agent: 'claude-code', model: 'opus', effort: '', mode: 'ask' } })
    await wait(FLUSH_MS)

    expect(h.latestInfo().setup).toMatchObject({ agent: 'claude-code', model: 'opus' })
    h.send('retry')
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toHaveLength(1)
    expect(h.asked('thread.sendTurn')).toHaveLength(1)
  })
})

describe('S037: Pending cross-agent model survives permission changes and thread.settings broadcasts', () => {
  it('keeps Codex model and effort across setApproval and settings broadcast, then moves on send', async () => {
    const h = await openReady({
      'thread.setApproval': () => {
        h.pushSettings({ model: 'opus', effort: 'medium', approval: 'full' })
        return {}
      },
      'thread.changeProvider': () => ({}),
      'thread.sendTurn': () => ({ queued: false, turnId: 't2' }),
    })

    h.setSetup(CODEX_HIGH)
    await wait(FLUSH_MS)
    h.setSetup({ mode: 'full' })
    await wait(FLUSH_MS)

    expect(h.asked('thread.setApproval')).toEqual([{ threadId: 'th-1', approval: 'full' }])
    expect(h.latestInfo().setup).toEqual({ ...CODEX_HIGH, mode: 'full' })

    h.send('ship it')
    await wait(FLUSH_MS)
    expect(h.asked('thread.changeProvider')).toEqual([
      expect.objectContaining({
        threadId: 'th-1',
        provider: 'codex',
        model: 'gpt-5.5',
        effort: 'high',
        approval: 'full',
      }),
    ])
    expect(h.asked('thread.sendTurn')).toEqual([
      expect.objectContaining({ threadId: 'th-1', model: 'gpt-5.5', effort: 'high' }),
    ])
  })
})
