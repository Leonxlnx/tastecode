import { describe, expect, it, vi } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { Store } from '../store'
import { ThreadModel } from '../state/thread-model'
import type { ThreadScreenState } from '../state/thread-session'
import type { ThreadPatch } from '../view/types'

vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: { readPreference: () => null, writePreference: () => undefined },
}))

const model = new ThreadModel()
const screen = new Store<ThreadScreenState>({
  status: 'ready',
  error: undefined,
  view: model.view(),
  approval: 'ask',
  olderCursor: undefined,
  loadingOlder: false,
  queue: [],
  unconfirmed: new Set(),
  canSteer: false,
  elsewhere: false,
})
const session = {
  state: screen,
  caughtUp: true,
  readWhole: vi.fn(async (_itemId: string) => undefined),
  respondToApproval: vi.fn(async (_id: string, _decision: string) => undefined),
}

vi.mock('../state/app', async () => {
  const { Store: AppStore } = await import('../store')
  return {
    sessions: { acquire: () => session, release: vi.fn() },
    projects: {
      state: new AppStore({ status: 'ready', error: undefined, activity: {}, projects: [] }),
      refresh: vi.fn(async () => link.refreshed()),
    },
    catalog: { state: new AppStore({ status: 'ready', sources: [] }), ensure: vi.fn() },
    connection: {
      request: vi.fn(async (method: string, params: Record<string, unknown>) =>
        link.answer(method, params),
      ),
      on: (channel: string, listener: (data: unknown) => void) => {
        link.listeners.set(channel, listener)
        return () => link.listeners.delete(channel)
      },
      onOpen: () => () => undefined,
    },
  }
})

const shareChoice = vi.hoisted(() => vi.fn())
vi.mock('../state/last-choice', () => ({ shareChoice }))

const link = vi.hoisted(() => ({
  listeners: new Map<string, (data: unknown) => void>(),
  refreshed: (): void => undefined,
  answer: async (method: string, _params: Record<string, unknown>): Promise<unknown> =>
    method === 'thread.settings' ? {} : { threadId: 't', version: '1', files: [] },
}))

const { OpenThread, reconcileStartedSources, startedSources } = await import('./open-thread')
const app = await import('../state/app')

function apply(event: DomainEvent): void {
  model.apply(event)
  screen.set((current) => ({ ...current, view: model.view() }))
}

const item = (patch: Partial<Item> & Pick<Item, 'id'>): Item => ({
  turnId: 't1',
  type: 'message',
  role: 'assistant',
  status: 'started',
  createdAt: 1,
  ...patch,
})

describe('an open chat on the screens', () => {
  it('sends a streaming reply alone, without the rows around it or their order', () => {
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('t', (patch) => patches.push(patch))
    apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 't', status: 'running', createdAt: 1 },
    })
    apply({
      type: 'item.completed',
      item: item({ id: 'u', role: 'user', status: 'completed', text: 'Hi' }),
    })
    apply({ type: 'item.started', item: item({ id: 'a' }) })
    const before = patches.length
    apply({ type: 'item.delta', turnId: 't1', itemId: 'a', textDelta: 'Hel' })
    apply({ type: 'item.delta', turnId: 't1', itemId: 'a', textDelta: 'lo' })
    const streamed = patches.slice(before)
    expect(streamed).toHaveLength(2)
    for (const patch of streamed) {
      expect(patch.order).toBeNull()
      expect(patch.rows.map((row) => row.key)).toEqual(['a'])
    }
    expect(streamed.at(-1)?.rows[0]).toMatchObject({
      kind: 'assistant',
      text: 'Hello',
      streaming: true,
    })
    expect(patches[0]).toMatchObject({ reset: true, order: [] })
    expect(thread.meta().now).toMatchObject({ after: 'u', words: 'Writing' })
    apply({
      type: 'item.completed',
      item: item({ id: 'a', text: "I'll read the four files in that order.", status: 'completed' }),
    })
    apply({
      type: 'item.started',
      item: item({ id: 'cmd', type: 'command', command: 'cat weather.md' }),
    })
    expect(thread.meta().now).toMatchObject({
      after: 'a',
      words: 'Read the four files in that order',
      steps: 1,
    })
    apply({
      type: 'item.completed',
      item: item({ id: 'cmd', type: 'command', command: 'cat weather.md', status: 'completed' }),
    })
    thread.close()
  })

  it('asks for a long step whole when it is opened, and only then', async () => {
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('t', (patch) => patches.push(patch))
    apply({
      type: 'item.completed',
      item: item({
        id: 'script',
        turnId: 't2',
        type: 'command',
        status: 'completed',
        command: 'cat',
        shortened: { command: 9_000 },
      }),
    })
    expect(patches.at(-1)?.rows.map((row) => row.key)).toEqual(['steps:script'])
    expect(await thread.step('steps:gone', 'step:script')).toBeNull()
    expect(await thread.step('steps:script', 'step:other')).toBeNull()
    expect(session.readWhole).not.toHaveBeenCalled()
    expect(await thread.step('steps:script', 'step:script')).toMatchObject({ whole: 'cat' })
    expect(session.readWhole.mock.calls).toEqual([['script']])
    thread.close()
  })

  it('uses the private checkout and ignores a step that disappears during the read', async () => {
    app.projects.state.set({
      status: 'ready',
      error: undefined,
      activity: {},
      projects: [
        {
          path: '/repo',
          name: 'repo',
          pinned: false,
          createdAt: 1,
          sessions: [
            {
              id: 't',
              title: 'T',
              provider: 'codex',
              createdAt: 1,
              running: false,
              worktreePath: '/checkout',
            },
          ],
        },
      ],
    })
    const thread = new OpenThread('t', () => {})
    apply({
      type: 'item.completed',
      item: item({
        id: 'checkout',
        turnId: 't3',
        type: 'file_change',
        status: 'completed',
        path: '/checkout/src/app.ts',
      }),
    })
    expect(await thread.step('steps:checkout', 'step:checkout')).toMatchObject({
      whole: 'src/app.ts',
    })
    session.readWhole.mockImplementationOnce(async () => {
      apply({ type: 'turn.completed', turnId: 't2', status: 'completed', completedAt: 30 })
    })
    expect(await thread.step('steps:script', 'step:script')).toBeNull()
    thread.close()
  })

  it('tells the screens which rows are gone when a read replaces the transcript', () => {
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('t', (patch) => patches.push(patch))
    const fresh = new ThreadModel()
    screen.set((current) => ({ ...current, view: fresh.view() }))
    expect(patches.at(-1)).toMatchObject({ rows: [], order: [] })
    thread.close()
  })

  it('shows the setup the computer keeps and follows a change from another client', async () => {
    const reasoning = (id: string) => ({
      id,
      displayName: id,
      reasoningEfforts: ['low', 'high'],
      serviceTiers: [{ id: 'fast', name: 'Fast', description: '' }],
    })
    app.projects.state.set({
      status: 'ready',
      error: undefined,
      activity: {},
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [{ id: 't', title: 'T', provider: 'codex', createdAt: 1, running: false }],
        },
      ],
    })
    app.catalog.state.set({
      status: 'ready',
      sources: [
        {
          provider: 'codex',
          key: 'codex',
          name: 'Codex',
          capabilities: undefined,
          status: 'ready',
          models: [reasoning('a'), reasoning('b')],
        },
      ],
    } as never)
    const written: Array<Record<string, unknown>> = []
    link.answer = async (method, params) => {
      if (method === 'thread.settings') return { model: 'b', effort: 'low', approval: 'auto' }
      if (method === 'thread.setSettings') {
        written.push(params)
        const { threadId: _threadId, ...setup } = params
        return { ...setup, approval: 'auto' }
      }
      return { threadId: 't', version: '1', files: [] }
    }
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('t', (patch) => patches.push(patch))
    await vi.waitFor(() =>
      expect(patches.at(-1)?.meta.setup).toMatchObject({
        model: 'b',
        effort: 'low',
        access: 'auto',
      }),
    )

    // The desktop picks Fast and full access; the phone shows it without asking.
    link.listeners.get('thread.settings')?.({
      threadId: 't',
      settings: { model: 'b', effort: 'low', serviceTier: 'fast', approval: 'full' },
    })
    expect(patches.at(-1)?.meta.setup).toMatchObject({
      tier: 'fast',
      tierName: 'Fast',
      access: 'full',
    })

    // A model the source does not list, as a desktop's own custom model, stays the chat's model.
    link.listeners.get('thread.settings')?.({
      threadId: 't',
      settings: { model: 'my-custom', effort: 'low', approval: 'full' },
    })
    expect(patches.at(-1)?.meta.setup).toMatchObject({
      model: 'my-custom',
      modelName: 'My-Custom',
      effort: 'low',
    })
    link.listeners.get('thread.settings')?.({
      threadId: 't',
      settings: { model: 'b', effort: 'low', serviceTier: 'fast', approval: 'full' },
    })

    // The phone changes the effort; the whole setup goes to the computer.
    await thread.setEffort('high')
    expect(written.at(-1)).toEqual({
      threadId: 't',
      model: 'b',
      effort: 'high',
      serviceTier: 'fast',
    })
    expect(shareChoice).toHaveBeenLastCalledWith({ effort: 'high' })
    thread.close()
  })

  it('shows a move to another provider at once, while the computer starts the chat there', async () => {
    const model = (id: string) => ({ id, displayName: id, reasoningEfforts: [], serviceTiers: [] })
    const onProvider = (provider: string) =>
      app.projects.state.set({
        status: 'ready',
        error: undefined,
        activity: {},
        projects: [
          {
            path: '/p',
            name: 'p',
            pinned: false,
            createdAt: 1,
            sessions: [{ id: 't', title: 'T', provider, createdAt: 1, running: false }],
          },
        ],
      } as never)
    onProvider('codex')
    app.catalog.state.set({
      status: 'ready',
      sources: [
        {
          provider: 'codex',
          key: 'codex',
          name: 'Codex',
          capabilities: undefined,
          status: 'ready',
          models: [model('a')],
        },
        {
          provider: 'claude-code',
          key: 'claude-code',
          name: 'Claude Code',
          capabilities: undefined,
          status: 'ready',
          models: [model('opus')],
        },
      ],
    } as never)
    let settings = { model: 'a' }
    let answer: (error?: Error) => void = () => undefined
    link.answer = async (method) => {
      if (method === 'thread.settings') return settings
      if (method === 'thread.changeProvider') {
        return new Promise((resolve, reject) => {
          answer = (error) => (error ? reject(error) : resolve({}))
        })
      }
      return { threadId: 't', version: '1', files: [] }
    }
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('t', (patch) => patches.push(patch))
    await vi.waitFor(() =>
      expect(patches.at(-1)?.meta.setup).toMatchObject({ sourceKey: 'codex', model: 'a' }),
    )

    // The computer refuses: the chat shows where it still is.
    const refused = thread.setModel('claude-code', 'opus')
    await vi.waitFor(() =>
      expect(patches.at(-1)?.meta.setup).toMatchObject({ sourceKey: 'claude-code', model: 'opus' }),
    )
    answer(new Error('Claude Code is not signed in.'))
    await expect(refused).rejects.toThrow('not signed in')
    expect(patches.at(-1)?.meta.setup).toMatchObject({ sourceKey: 'codex', model: 'a' })

    // Nor does the next new chat start on it.
    expect(shareChoice).not.toHaveBeenCalledWith(expect.objectContaining({ model: 'opus' }))

    // The computer moves it: the pick stays shown, never the old provider in between.
    const moved = thread.setModel('claude-code', 'opus')
    await vi.waitFor(() =>
      expect(patches.at(-1)?.meta.setup).toMatchObject({ sourceKey: 'claude-code', model: 'opus' }),
    )
    const shown = patches.length - 1
    link.refreshed = () => onProvider('claude-code')
    settings = { model: 'opus' }
    answer()
    await moved
    expect(shareChoice).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({ provider: 'claude-code' }),
        model: 'opus',
      }),
    )
    expect(patches.slice(shown).map((patch) => patch.meta.setup.sourceKey)).not.toContain('codex')
    expect(patches.at(-1)?.meta.setup).toMatchObject({ sourceKey: 'claude-code', model: 'opus' })
    link.refreshed = () => undefined
    thread.close()
  })

  it('answers only the request that was read, on a chat that has caught up', async () => {
    const thread = new OpenThread('t', () => undefined)
    const seen = { subject: 'npm test', path: null, folder: null, reason: null }
    const ask = (command: string) =>
      apply({
        type: 'approval.requested',
        request: { id: 'same', kind: 'command', command, createdAt: 1 },
      })
    ask('npm test')

    session.caughtUp = false
    await expect(thread.decide('same', seen, 'approve')).rejects.toThrow('catch up')
    session.caughtUp = true

    // The engine asks something else under the id it used before.
    apply({ type: 'approval.resolved', id: 'same' })
    ask('rm -rf build')
    await expect(thread.decide('same', seen, 'approve')).rejects.toThrow('request changed')
    expect(session.respondToApproval).not.toHaveBeenCalled()

    await thread.decide('same', { ...seen, subject: 'rm -rf build' }, 'deny')
    expect(session.respondToApproval).toHaveBeenCalledExactlyOnceWith('same', 'deny')
    apply({ type: 'approval.resolved', id: 'same' })
    thread.close()
  })
})

describe('transcript updates', () => {
  it('drops resolved source hints and never carries hints to another computer', () => {
    reconcileStartedSources('first')
    startedSources.set('one', { source: 'a', project: '/p' })
    startedSources.set('two', { source: 'b', project: '/p' })
    reconcileStartedSources('first', ['one'])
    expect([...startedSources.keys()]).toEqual(['two'])
    reconcileStartedSources('second')
    expect(startedSources.size).toBe(0)
  })

  it('does the same work with 100 and 10000 old messages and preserves snapshots', () => {
    const measure = (count: number) => {
      const state = new ThreadModel()
      let reads = 0,
        copied = 0
      for (let i = 0; i < count; i++) {
        const old = item({ id: 'old' + i, status: 'completed', turnId: 'old', role: 'user' })
        state.apply({
          type: 'item.completed',
          item: new Proxy(old, {
            get(target, key) {
              reads++
              return Reflect.get(target, key)
            },
          }),
        })
      }
      state.apply({
        type: 'turn.started',
        turn: { id: 'live', threadId: 'bench', status: 'running', createdAt: 1 },
      })
      state.apply({ type: 'item.started', item: item({ id: 'reply', turnId: 'live', text: 'Hi' }) })
      // A later background check must not move the streaming item into the prefix.
      state.apply({
        type: 'item.completed',
        item: item({
          id: 'check',
          turnId: 'old',
          status: 'completed',
          type: 'tool_call',
          subagent: { id: 'check', state: 'completed', check: true },
        }),
      })
      const before = state.view()
      screen.set((s) => ({ ...s, view: before }))
      const push = vi.fn()
      const thread = new OpenThread('bench', push)
      reads = 0
      const slice = Array.prototype.slice
      const concat = Array.prototype.concat
      try {
        Array.prototype.slice = function (...args) {
          const result = slice.apply(this, args)
          if (result.length >= count) copied += result.length
          return result
        }
        Array.prototype.concat = function (...args) {
          const result = concat.apply(this, args)
          if (result.length >= count) copied += result.length
          return result
        }
        thread.flush()
        state.apply({ type: 'item.delta', turnId: 'live', itemId: 'reply', textDelta: '!' })
        screen.set((s) => ({ ...s, view: state.view() }))
      } finally {
        Array.prototype.slice = slice
        Array.prototype.concat = concat
      }
      const work = { reads, copied }
      expect(push.mock.calls.at(-1)?.[0]).toMatchObject({
        order: null,
        rows: [{ key: 'reply', text: 'Hi!' }],
      })
      expect(before.items.at(-2)?.id).toBe('check')
      expect(before.items.at(-1)).toMatchObject({ id: 'reply', text: 'Hi' })
      thread.resend()
      expect(push.mock.calls.at(-1)?.[0].rows).toHaveLength(count + 2)
      thread.close()
      return work
    }
    const short = measure(100)
    expect(measure(10_000)).toEqual(short)
    expect(short).toEqual({ reads: 0, copied: 0 })
  })

  it('keeps a settings push when an earlier read arrives late', async () => {
    const original = link.answer
    let finish!: (value: unknown) => void
    link.answer = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const thread = new OpenThread('same', vi.fn())
    link.answer = original
    try {
      link.listeners.get('thread.settings')?.({ threadId: 'same', settings: { model: 'new' } })
      finish({ model: 'old' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(thread.meta().setup.model).toBe('new')
    } finally {
      thread.close()
    }
  })

  it('cancels a scheduled flush and ignores late settings after reopening', async () => {
    const old = vi.fn(),
      fresh = vi.fn()
    const original = link.answer
    let finish!: (value: unknown) => void
    link.answer = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const first = new OpenThread('closed', old, 'a')
    first.schedule()
    first.close()
    old.mockClear()
    link.answer = original
    const second = new OpenThread('closed', fresh, 'b')
    finish({ model: 'late' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(old).not.toHaveBeenCalled()
    expect(second.meta().setup.model).not.toBe('late')
    second.close()
  })

  it('keeps late checks with the original answer and sends only the current full findings', async () => {
    const patches: ThreadPatch[] = []
    const thread = new OpenThread('checks', (patch) => patches.push(patch))
    const send = vi.spyOn(thread, 'send').mockResolvedValue(undefined)
    const start = (id: string) =>
      apply({
        type: 'turn.started',
        turn: { id, threadId: 'checks', status: 'running', createdAt: 1 },
      })
    const check = (id: string, summary: string) =>
      apply({
        type: 'item.completed',
        item: item({
          id,
          turnId: 'original',
          status: 'completed',
          type: 'tool_call',
          subagent: { id, provider: 'claude-code', check: true, state: 'completed', summary },
        }),
      })
    try {
      start('original')
      apply({
        type: 'item.completed',
        item: item({ id: 'old-answer', turnId: 'original', status: 'completed', text: 'Ready' }),
      })
      apply({ type: 'turn.completed', turnId: 'original', status: 'completed', completedAt: 10 })
      start('later')
      apply({ type: 'item.started', item: item({ id: 'later-answer', turnId: 'later' }) })
      check('old-check', 'First report')
      check('new-check', 'Check the chart.')
      expect(patches.at(-1)?.order?.slice(-3)).toEqual(['old-answer', 'new-check', 'later-answer'])
      await expect(thread.sendCheck('new-check')).rejects.toThrow('finish')
      apply({ type: 'item.delta', turnId: 'later', itemId: 'later-answer', textDelta: 'Hello' })
      expect(patches.at(-1)?.rows.map((row) => row.key)).toEqual(['later-answer'])
      apply({ type: 'turn.completed', turnId: 'later', status: 'completed', completedAt: 20 })
      await expect(thread.sendCheck('old-check')).rejects.toThrow('full check')
      await thread.sendCheck('new-check')
      expect(send).toHaveBeenCalledExactlyOnceWith(
        'Claude Code checked your changes and found this. Look into each point and fix the ones that hold.\n\nCheck the chart.',
        [],
      )
    } finally {
      thread.close()
    }
  })
})
