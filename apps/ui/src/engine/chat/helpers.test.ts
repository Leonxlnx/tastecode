import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item, Subagent } from '../core/dev'
import { endedWithTurn, HelperRows, helperList, helperOf, savedEvents } from './helpers'
import { toolRow } from './items'
import { ChatMirror } from './mirror'

const agent = (over: Partial<Subagent> = {}): Subagent => ({
  id: 'a1',
  name: 'Explore',
  description: 'Find the token refresh',
  state: 'running',
  ...over,
})

const call = (id: string, subagent: Subagent, status: Item['status'] = 'started'): Item => ({
  id,
  turnId: 't1',
  type: 'tool_call',
  status,
  text: `Agent\n${JSON.stringify({ description: subagent.description, prompt: 'Look around' })}`,
  createdAt: 1000,
  subagent,
})

const helper = (over: Partial<ChatHelper> & { item: string }): ChatHelper => ({
  state: 'running',
  at: 1000,
  ...over,
})

describe('helperOf', () => {
  it('says that one waits its turn only until it is over, and names its branch', () => {
    const at = { id: 'c', createdAt: 0 }
    const waiting = agent({ state: 'running', queued: true, branch: 'harness/abc' })
    expect(helperOf(at, waiting)).toMatchObject({ queued: true, branch: 'harness/abc' })
    const done = helperOf(at, { ...waiting, state: 'completed' })
    expect(done).not.toHaveProperty('queued')
    expect(done.branch).toBe('harness/abc')
    expect(endedWithTurn(helperOf(at, waiting), 'stopped')).not.toHaveProperty('queued')
  })

  it('says what the row shows of a running helper', () => {
    const one = helperOf(
      { id: 'c1', createdAt: 1000 },
      agent({ background: true, toolUses: 3, tokens: 5200, lastTool: 'Grep', attention: 'input' }),
    )
    expect(one).toEqual({
      item: 'c1',
      name: 'Explore',
      task: 'Find the token refresh',
      state: 'running',
      background: true,
      tools: 3,
      tokens: 5200,
      at: 1000,
      now: 'Searching',
      needs: 'input',
    })
  })

  it('says what it is doing in the words of a step, whatever the agent calls its tool', () => {
    const now = (lastTool: string) => helperOf({ id: 'c', createdAt: 0 }, agent({ lastTool })).now
    expect(['Bash', 'shell', 'Edit', 'Read'].map(now)).toEqual([
      'Running a command',
      'Running a command',
      'Editing a file',
      'Reading a file',
    ])
    expect(now('mcp__github__list_issues')).toBe('List issues · github')
  })

  it('keeps how long a finished one took, and not the tool it was on', () => {
    const one = helperOf(
      { id: 'c1', createdAt: 1000 },
      agent({
        state: 'completed',
        durationMs: 41_000,
        endedAt: 90_000,
        lastTool: 'Read',
        attention: 'approval',
      }),
    )
    expect(one).toMatchObject({ state: 'done', ms: 41_000, ended: 90_000 })
    expect(one).not.toHaveProperty('now')
    expect(one).not.toHaveProperty('needs')
  })

  it('has a workflow with its agents by phase, and counts them where only they were told', () => {
    const at = { id: 'c1', createdAt: 1000 }
    const agents = [
      {
        id: '1',
        label: 'Map',
        phase: 0,
        state: 'completed' as const,
        durationMs: 9,
        summary: 'Two.',
      },
      { id: '2', label: 'Look', phase: 1, state: 'failed' as const, effort: 'high' },
      {
        id: '3',
        state: 'running' as const,
        startedAt: 5,
        doing: 'Reading a.ts',
        transcriptId: 't3',
      },
      { id: '4', state: 'queued' as const, task: 'Look at b.ts' },
    ]
    const flow = { name: 'review-all', phases: ['Map', 'Look'], agents }
    expect(helperOf(at, agent({ type: 'x', effort: 'low', workflow: flow }))).toMatchObject({
      type: 'x',
      effort: 'low',
      workflow: {
        name: 'review-all',
        phases: ['Map', 'Look'],
        agents: [
          { id: '1', label: 'Map', phase: 0, state: 'done', ms: 9, report: 'Two.' },
          { id: '2', label: 'Look', phase: 1, state: 'failed', effort: 'high' },
          { id: '3', state: 'running', at: 5, now: 'Reading a.ts', transcript: 't3' },
          { id: '4', state: 'queued', task: 'Look at b.ts' },
        ],
        total: 4,
        ended: 2,
        failed: 1,
      },
    })
    const now = (doing: string) =>
      helperOf(at, agent({ workflow: { agents: [{ id: '1', state: 'running', doing }] } }))
        .workflow!.agents![0]!.now
    expect([
      now('Read · src/a.ts'),
      now('Bash · pnpm test'),
      now('mcp__github__list_issues'),
    ]).toEqual(['Reading a.ts', 'Running pnpm test', 'List issues · github'])
    expect(now('Settings.tsx')).toBe('Settings.tsx')
    // Told of more than are listed: what was told counts.
    const told = { agents: agents.slice(0, 1), total: 22, ended: 7, failed: 0 }
    expect(helperOf(at, agent({ workflow: told })).workflow).toMatchObject({ total: 22, ended: 7 })
  })

  it('has no agent of a workflow at work any more once that is over', () => {
    const at = { id: 'c1', createdAt: 1000 }
    const agents = [
      { id: '1', state: 'completed' as const, durationMs: 9 },
      { id: '2', state: 'running' as const, startedAt: 5, doing: 'Reading a.ts' },
      { id: '3', state: 'queued' as const },
    ]
    // The app closed under it: its last snapshot has them as they were.
    const cut = helperOf(at, agent({ state: 'interrupted', workflow: { agents, total: 3 } }))
    expect(cut.workflow!.agents).toEqual([
      { id: '1', state: 'done', ms: 9 },
      { id: '2', state: 'stopped', at: 5 },
      { id: '3', state: 'stopped' },
    ])
    const runs = helperOf(at, agent({ workflow: { agents, total: 3 } }))
    expect(endedWithTurn(runs, 'stopped', 20).workflow).toEqual(cut.workflow)
  })

  it('names the four ways a helper can stand', () => {
    const states = (['running', 'completed', 'failed', 'interrupted'] as const).map(
      (state) => helperOf({ id: 'c', createdAt: 0 }, agent({ state })).state,
    )
    expect(states).toEqual(['running', 'done', 'failed', 'stopped'])
  })
})

describe('the rows a mirror makes', () => {
  it('carry the helper on the call that started it', () => {
    const mirror = new ChatMirror({
      cwd: 'E:/work',
      setup: { agent: '', model: '', effort: '', mode: 'ask' },
    })
    mirror.replay([
      {
        seq: 1,
        event: {
          type: 'turn.started',
          turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 900 },
        },
      },
      { seq: 2, event: { type: 'item.started', item: call('c1', agent({ toolUses: 2 })) } },
    ])
    const row = mirror.history().items[0]
    expect(row).toMatchObject({
      kind: 'tool',
      tool: 'agent',
      state: 'running',
      helper: { item: 'c1', name: 'Explore', state: 'running', tools: 2 },
    })
  })

  it('count a helper’s time from its start, not from when it was asked for', () => {
    const mirror = new ChatMirror({
      cwd: '',
      setup: { agent: '', model: '', effort: '', mode: 'ask' },
    })
    const says = (id: string, createdAt: number, over: Partial<Subagent>): void =>
      mirror.apply({
        type: 'item.completed',
        item: { ...call(id, agent({ id, ...over }), 'completed'), createdAt },
      })
    const since = () =>
      mirror
        .history()
        .items.flatMap((item) => (item.kind === 'tool' && item.helper ? [item.helper.at] : []))
    mirror.apply({
      type: 'turn.started',
      turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 900 },
    })
    // One waits for your yes, one for room; the server says when each began.
    says('c1', 1000, { attention: 'approval' })
    says('c2', 1000, { queued: true })
    expect(since()).toEqual([1000, 1000])
    says('c1', 201_000, {})
    says('c2', 61_000, {})
    expect(since()).toEqual([201_000, 61_000])
    // What it asks while it works doesn't start it again.
    says('c1', 201_000, { threadId: 'child', attention: 'approval' })
    says('c1', 300_000, { threadId: 'child' })
    expect(since()).toEqual([201_000, 61_000])
  })

  it('stop the helper of a call left open when its turn is stopped', () => {
    const mirror = new ChatMirror({
      cwd: '',
      setup: { agent: '', model: '', effort: '', mode: 'ask' },
    })
    const events: DomainEvent[] = [
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 900 },
      },
      { type: 'item.started', item: call('c1', agent({ lastTool: 'Grep' })) },
      // A background helper's call ends at once; the helper runs on.
      {
        type: 'item.completed',
        item: call('c2', agent({ id: 'a2', background: true }), 'completed'),
      },
      { type: 'turn.completed', turnId: 't1', status: 'interrupted', completedAt: 2000 },
    ]
    for (const event of events) mirror.apply(event)
    const rows = mirror.history().items.filter((item) => item.kind === 'tool')
    expect(rows[0]).toMatchObject({ state: 'done', helper: { state: 'stopped' } })
    expect(rows[0]).not.toHaveProperty('helper.now')
    expect(rows[1]).toMatchObject({
      state: 'running',
      helper: { state: 'running', background: true },
    })
  })
})

describe('the row of a helper', () => {
  it('counts one that was stopped as stopped, not as failed', () => {
    const state = (subagent: Subagent) => toolRow('r', call('c1', subagent, 'completed'), '').state
    expect(state(agent({ state: 'interrupted' }))).toBe('done')
    expect(state(agent({ state: 'failed' }))).toBe('failed')
  })
})

describe('endedWithTurn', () => {
  it('leaves a helper that had ended as it was', () => {
    const done = helper({ item: 'c', state: 'done', ms: 5 })
    expect(endedWithTurn(done, 'failed')).toBe(done)
  })

  it('says that one its turn cut off ended with that, not as it began', () => {
    const chat = new ChatMirror({
      cwd: '',
      setup: { agent: 'x', model: '', effort: '', mode: 'ask' },
      now: () => 900_000,
    })
    const events: DomainEvent[] = [
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'c', status: 'running', createdAt: 1000 },
      },
      { type: 'item.started', item: call('c1', agent()) },
      { type: 'turn.completed', turnId: 't1', status: 'interrupted', completedAt: 700_000 },
    ]
    events.forEach((event, at) => chat.apply(event, at + 1))
    expect(chat.history().items.find((item) => item.id === 'c1')).toMatchObject({
      state: 'done',
      helper: { state: 'stopped', at: 1000, ended: 700_000 },
    })
  })
})

const row = (id: string, over: Partial<ChatHelper> = {}, output?: string): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'agent',
  name: 'Agent',
  title: 'Agent',
  state: 'running',
  ...(output ? { output } : {}),
  helper: helper({ item: id, ...over }),
})

describe('HelperRows', () => {
  it('takes the helpers of a whole chat, with what each reported', () => {
    const rows = new HelperRows()
    const text: ChatItem = { id: 'x', kind: 'text', text: 'hello' }
    expect(rows.whole([text, row('c1', { name: 'Explore' }, 'Found it')])).toBe(true)
    expect([...rows.values()]).toEqual([
      helper({ item: 'c1', name: 'Explore', report: 'Found it' }),
    ])
    // The same again changes nothing.
    expect(rows.whole([text, row('c1', { name: 'Explore' }, 'Found it')])).toBe(false)
    // One of a workflow’s agents went on: the same row, and a change of it.
    const flow = (ended: number) =>
      row('c1', { name: 'Explore', workflow: { total: 2, ended, failed: 0 } }, 'Found it')
    expect([rows.whole([flow(0)]), rows.whole([flow(1)]), rows.whole([flow(1)])]).toEqual([
      true,
      true,
      false,
    ])
    // One gone (the chat read again without it) is gone here too.
    expect(rows.whole([text])).toBe(true)
    expect(rows.size).toBe(0)
  })

  it('reads only the helpers’ own rows of what happens, never streamed text', () => {
    const rows = new HelperRows()
    expect(
      rows.events([{ add: 'x', text: 'more' }, { item: { id: 'x', kind: 'text', text: 'a' } }]),
    ).toBe(false)
    expect(rows.events([{ item: row('c1', { tools: 1 }) }])).toBe(true)
    expect(rows.events([{ item: row('c1', { tools: 1 }) }])).toBe(false)
    expect(rows.events([{ item: row('c1', { tools: 2 }) }])).toBe(true)
    expect([...rows.values()][0]?.tools).toBe(2)
  })
})

describe('helperList', () => {
  it('puts running ones first, newest first in each, rows over the server’s list', () => {
    const list = helperList(
      [helper({ item: 'a', at: 1, state: 'done' }), helper({ item: 'b', at: 2 })],
      [
        helper({ item: 'b', at: 2, on: 'Codex · gpt-5', state: 'running', tools: 1 }),
        helper({ item: 'c', at: 3, state: 'failed' }),
        helper({ item: 'd', at: 0 }),
      ],
    )
    expect(list.map((one) => one.item)).toEqual(['b', 'd', 'c', 'a'])
    // The row's word wins; what only the list knows stays.
    expect(list[0]).toEqual(helper({ item: 'b', at: 2, on: 'Codex · gpt-5', tools: 1 }))
  })
})

describe('savedEvents', () => {
  it('tells a saved conversation as the events that make its rows', () => {
    const mirror = new ChatMirror({
      cwd: '',
      setup: { agent: '', model: '', effort: '', mode: 'ask' },
    })
    const items: Item[] = [
      {
        id: 'u',
        turnId: 't',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Look around',
        createdAt: 1,
      },
      {
        id: 'r',
        turnId: 't',
        type: 'tool_call',
        status: 'completed',
        text: 'Read\n{"file_path":"a.ts"}',
        createdAt: 2,
      },
      {
        id: 's',
        turnId: 't',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Done.',
        createdAt: 3,
      },
    ]
    mirror.replay(savedEvents(items))
    expect(mirror.history().items.map((item) => item.kind)).toEqual(['user', 'tool', 'text'])
  })
})
