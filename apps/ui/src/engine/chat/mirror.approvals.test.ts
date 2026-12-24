import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import type { DomainEvent, Item } from '../core/dev'
import { toolRows } from './items'
import { askIdOf, ChatMirror, type Entry } from './mirror'
import { createWaiting } from './waiting'
import { chatRowsOf } from '../../chat/rows'

const SETUP = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'ask' } as const
const makeMirror = (cwd = '/w/app', now = () => 5000) => new ChatMirror({ cwd, setup: SETUP, now })

const MULTI_DIFF = [
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,1 +1,2 @@',
  ' const a = 1',
  '+const a2 = 2',
  '--- /dev/null',
  '+++ b/src/b.ts',
  '@@ -0,0 +1,1 @@',
  '+export const b = 1',
  '--- a/secrets.env',
  '+++ b/secrets.env',
  '@@ -1,1 +1,1 @@',
  '-KEY=old',
  '+KEY=new',
].join('\n')

describe('S052: Codex edit approvals match their file_change step by item id', () => {
  const SINGLE_DIFF = '--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n'

  it('binds approval with no path to the open file_change step and avoids a duplicate nameless row', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'item.started',
        item: {
          id: 'fc-1',
          turnId: 't1',
          type: 'file_change',
          status: 'started',
          path: '/w/app/a.ts',
          text: SINGLE_DIFF,
          createdAt: 1001,
        },
      },
      2,
    )
    // Codex fileChange/requestApproval carries itemId as request.id and no file path.
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'fc-1', kind: 'file_change', createdAt: 1002 },
      },
      3,
    )

    const asking = chat.history().items
    expect(asking).toHaveLength(1)
    expect(asking[0]).toMatchObject({
      id: 'fc-1',
      kind: 'tool',
      tool: 'edit',
      detail: 'a.ts',
      state: 'asking',
      file: { path: 'a.ts', added: 1, removed: 1 },
    })
    expect(asking[0]!.kind === 'tool' && asking[0]!.hunks?.length).toBe(1)
    expect(chat.approvalOf('fc-1')).toBe('fc-1')
    expect(askIdOf(asking[0]!)).toBe('fc-1')

    // After Allow and completion, still only one edit row.
    chat.settleApproval('fc-1', true)
    chat.apply({ type: 'approval.resolved', id: 'fc-1', resolvedAt: 1003 }, 4)
    chat.apply(
      {
        type: 'item.completed',
        item: {
          id: 'fc-1',
          turnId: 't1',
          type: 'file_change',
          status: 'completed',
          path: '/w/app/a.ts',
          text: SINGLE_DIFF,
          createdAt: 1001,
        },
      },
      5,
    )
    const done = chat.history().items
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ id: 'fc-1', state: 'done', detail: 'a.ts' })
  })

  it('matches by item id when approval.requested arrives before item.started', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'fc-1', kind: 'file_change', createdAt: 1001 },
      },
      2,
    )
    chat.apply(
      {
        type: 'item.started',
        item: {
          id: 'fc-1',
          turnId: 't1',
          type: 'file_change',
          status: 'started',
          path: '/w/app/a.ts',
          text: SINGLE_DIFF,
          createdAt: 1002,
        },
      },
      3,
    )

    const items = chat.history().items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'ask:fc-1',
      detail: 'a.ts',
      state: 'asking',
      file: { path: 'a.ts', added: 1, removed: 1 },
    })
    expect(chat.approvalOf('ask:fc-1')).toBe('fc-1')
  })

  it('lists all affected files on a multi-file edit approval and denies all sibling rows when declined', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'item.started',
        item: {
          id: 'fc-multi',
          turnId: 't1',
          type: 'file_change',
          status: 'started',
          path: '/w/app/src/a.ts',
          text: MULTI_DIFF,
          createdAt: 1001,
        },
      },
      2,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'fc-multi', kind: 'file_change', createdAt: 1002 },
      },
      3,
    )

    const items = chat.history().items
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      id: 'fc-multi',
      state: 'asking',
      full: 'src/a.ts\nsrc/b.ts\nsecrets.env',
    })
    expect(chat.approvalOf('fc-multi')).toBe('fc-multi')

    chat.settleApproval('fc-multi', false)
    const afterDeny = chat.history().items
    expect(afterDeny.every((r) => r.kind === 'tool' && r.state === 'denied')).toBe(true)
  })
})

describe('S053: a second Codex approval reusing the same id shows again', () => {
  it('reopens the approval on the live command row after an earlier Allow + resolve', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'item.started',
        item: {
          id: 'cmd-1',
          turnId: 't1',
          type: 'command',
          status: 'started',
          command: 'npm test',
          createdAt: 1001,
        },
      },
      2,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'cmd-1', kind: 'command', command: 'npm test', createdAt: 1002 },
      },
      3,
    )
    // Duplicate while still open is ignored.
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'cmd-1', kind: 'command', command: 'npm test', createdAt: 1003 },
      },
      4,
    )
    expect(chat.history().items).toHaveLength(1)

    // User allows the first attempt; server resolves it.
    chat.settleApproval('cmd-1', true)
    chat.apply({ type: 'approval.resolved', id: 'cmd-1', resolvedAt: 1004 }, 5)
    expect(chat.history().items[0]).toMatchObject({ id: 'cmd-1', state: 'running' })
    expect(chat.approvalOf('cmd-1')).toBeUndefined()

    // Sandbox retry reuses the same itemId for a second permission ask.
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'cmd-1', kind: 'command', command: 'npm test', createdAt: 1010 },
      },
      6,
    )
    const retried = chat.history().items
    expect(retried).toHaveLength(1)
    expect(retried[0]).toMatchObject({ id: 'cmd-1', state: 'asking', detail: 'npm test' })
    expect(chat.approvalOf('cmd-1')).toBe('cmd-1')
    expect(askIdOf(retried[0]!)).toBe('cmd-1')
  })

  it('gives a fresh card if the previous step has already ended before the reused id is asked again', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'item.started',
        item: {
          id: 'cmd-1',
          turnId: 't1',
          type: 'command',
          status: 'started',
          command: 'ls',
          createdAt: 1001,
        },
      },
      2,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'cmd-1', kind: 'command', command: 'ls', createdAt: 1002 },
      },
      3,
    )
    chat.settleApproval('cmd-1', true)
    chat.apply({ type: 'approval.resolved', id: 'cmd-1', resolvedAt: 1003 }, 4)
    chat.apply(
      {
        type: 'item.completed',
        item: {
          id: 'cmd-1',
          turnId: 't1',
          type: 'command',
          status: 'failed',
          command: 'ls',
          exitCode: 1,
          createdAt: 1001,
        },
      },
      5,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'cmd-1', kind: 'command', command: 'ls', createdAt: 1010 },
      },
      6,
    )

    const items = chat.history().items
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'cmd-1', state: 'failed' })
    expect(items[1]).toMatchObject({ id: 'ask:cmd-1', state: 'asking', detail: 'ls' })
    expect(chat.approvalOf('ask:cmd-1')).toBe('cmd-1')
  })

  it('replays a retried approval with resolvedAt cleanly onto the live command row', () => {
    const entries: Entry[] = [
      {
        seq: 1,
        event: {
          type: 'turn.started',
          turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
        },
      },
      {
        seq: 2,
        event: {
          type: 'item.started',
          item: {
            id: 'cmd-1',
            turnId: 't1',
            type: 'command',
            status: 'started',
            command: 'npm test',
            createdAt: 1001,
          },
        },
      },
      {
        seq: 3,
        event: {
          type: 'approval.requested',
          request: { id: 'cmd-1', kind: 'command', command: 'npm test', createdAt: 1002 },
        },
      },
      { seq: 4, event: { type: 'approval.resolved', id: 'cmd-1', resolvedAt: 1004 } },
      {
        seq: 5,
        event: {
          type: 'approval.requested',
          request: { id: 'cmd-1', kind: 'command', command: 'npm test', createdAt: 1010 },
        },
      },
    ]
    const chat = makeMirror()
    chat.replay(entries)
    const items = chat.history().items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'cmd-1', state: 'asking', detail: 'npm test' })
    expect(chat.approvalOf('cmd-1')).toBe('cmd-1')
  })
})

describe('S055: re-announced sub-agent approvals stay visible after turn end & helpers route to Waiting', () => {
  it('moves a re-announced standalone approval after a finished turn to the end (matching replay)', () => {
    const events: DomainEvent[] = [
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      {
        type: 'item.completed',
        item: {
          id: 'u1',
          turnId: 't1',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'Run helper',
          createdAt: 1000,
        },
      },
      {
        type: 'approval.requested',
        request: { id: 'sub-req-1', kind: 'command', command: 'rm -f tmp.log', createdAt: 1001 },
      },
      {
        type: 'item.completed',
        item: {
          id: 'm1',
          turnId: 't1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text: 'I started a background agent.',
          createdAt: 1002,
        },
      },
      { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1003 },
      // Adapter re-announces the sub-agent's still-open request after the parent turn ends.
      { type: 'approval.resolved', id: 'sub-req-1', resolvedAt: 1004 },
      {
        type: 'approval.requested',
        request: { id: 'sub-req-1', kind: 'command', command: 'rm -f tmp.log', createdAt: 1005 },
      },
    ]

    const live = makeMirror()
    events.forEach((event, idx) => live.apply(event, idx + 1))

    const replayed = makeMirror()
    replayed.replay(events.map((event, idx) => ({ seq: idx + 1, event })))

    expect(live.history().items.at(-1)).toMatchObject({
      id: 'ask:sub-req-1',
      state: 'asking',
      detail: 'rm -f tmp.log',
    })
    expect(replayed.history().items.at(-1)).toMatchObject({
      id: 'ask:sub-req-1',
      state: 'asking',
      detail: 'rm -f tmp.log',
    })
    expect(live.approvalOf('ask:sub-req-1')).toBe('sub-req-1')

    // In chatRowsOf, the live re-announced card stands after the turn and is NOT buried in WorkRow.
    const { rows } = chatRowsOf(live.history().items)
    const last = rows.at(-1)!
    expect(last.kind).toBe('steps')
    if (last.kind === 'steps') {
      expect(last.items[0]).toMatchObject({ id: 'ask:sub-req-1', state: 'asking' })
    }
  })

  it('proves upstream helper attention routes to Waiting for a running helper even after parent turn ends', () => {
    const waiting = createWaiting({ cwdOf: () => '/w/app' })
    waiting.heard('t1', {
      type: 'item.started',
      item: {
        id: 'agent-1',
        turnId: 't1',
        type: 'tool_call',
        status: 'started',
        createdAt: 1000,
        subagent: {
          id: 'sub-1',
          name: 'Scout',
          description: 'Inspect repo',
          state: 'running',
          threadId: 'child-1',
          attention: 'approval',
        },
      },
    })
    waiting.heard('t1', {
      type: 'turn.completed',
      turnId: 't1',
      status: 'completed',
      completedAt: 1005,
    })
    expect(waiting.of('t1')).toMatchObject([
      { id: 'helper:agent-1', kind: 'approval', helper: 'agent-1', text: 'Scout: Inspect repo' },
    ])
  })
})

describe('S056: app-ask- approvals survive turn.completed and thread.error until explicitly resolved', () => {
  it('keeps app-ask- open across turn.completed, thread.error, and replay, closing only on approval.resolved', () => {
    const events: DomainEvent[] = [
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      {
        type: 'approval.requested',
        request: {
          id: 'app-ask-sched-1',
          kind: 'permissions',
          reason: 'Create daily backup schedule',
          createdAt: 1001,
        },
      },
      { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1002 },
      { type: 'thread.error', threadId: 't1', message: 'Transient error' },
    ]

    const live = makeMirror()
    events.forEach((event, idx) => live.apply(event, idx + 1))

    const askLive = live.history().items.find((i) => i.id === 'ask:app-ask-sched-1')
    expect(askLive).toMatchObject({ id: 'ask:app-ask-sched-1', state: 'asking' })
    expect(live.approvalOf('ask:app-ask-sched-1')).toBe('app-ask-sched-1')

    const replayed = makeMirror()
    replayed.replay(events.map((event, idx) => ({ seq: idx + 1, event })))
    const askReplayed = replayed.history().items.find((i) => i.id === 'ask:app-ask-sched-1')
    expect(askReplayed).toMatchObject({ id: 'ask:app-ask-sched-1', state: 'asking' })
    expect(replayed.approvalOf('ask:app-ask-sched-1')).toBe('app-ask-sched-1')

    // Explicit resolution closes it both live and on replay.
    const resolved: DomainEvent = {
      type: 'approval.resolved',
      id: 'app-ask-sched-1',
      resolvedAt: 1010,
    }
    live.apply(resolved, 5)
    expect(live.history().items.find((i) => i.id === 'ask:app-ask-sched-1')).toMatchObject({
      state: 'done',
    })
    expect(live.approvalOf('ask:app-ask-sched-1')).toBeUndefined()

    const replayedDone = makeMirror()
    replayedDone.replay([...events, resolved].map((event, idx) => ({ seq: idx + 1, event })))
    expect(replayedDone.history().items.find((i) => i.id === 'ask:app-ask-sched-1')).toBeUndefined()
  })

  it('still denies ordinary agent approvals when a turn ends', () => {
    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply(
      {
        type: 'approval.requested',
        request: { id: 'ordinary-1', kind: 'command', command: 'echo hi', createdAt: 1001 },
      },
      2,
    )
    chat.apply({ type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1002 }, 3)
    expect(chat.history().items.find((i) => i.id === 'ask:ordinary-1')).toMatchObject({
      state: 'denied',
    })
    expect(chat.approvalOf('ask:ordinary-1')).toBeUndefined()
  })
})

describe('S077: multi-file file_change expands to one row per file', () => {
  it('splits a multi-file diff into per-file rows with isolated hunks, counts and turn files', () => {
    const item: Item = {
      id: 'fc-1',
      turnId: 't1',
      type: 'file_change',
      status: 'completed',
      path: '/w/app/src/a.ts',
      text: MULTI_DIFF,
      linesAdded: 3,
      linesRemoved: 1,
      createdAt: 1000,
    }
    const rows = toolRows('fc-1', item, '/w/app')
    expect(rows).toHaveLength(3)
    expect(rows.map((r) => ({ id: r.id, title: r.title, detail: r.detail, file: r.file }))).toEqual(
      [
        {
          id: 'fc-1',
          title: 'Edit',
          detail: 'src/a.ts',
          file: { path: 'src/a.ts', added: 1, removed: 0 },
        },
        {
          id: 'fc-1:file:1',
          title: 'Write',
          detail: 'src/b.ts',
          file: { path: 'src/b.ts', added: 1, removed: 0, created: true },
        },
        {
          id: 'fc-1:file:2',
          title: 'Edit',
          detail: 'secrets.env',
          file: { path: 'secrets.env', added: 1, removed: 1 },
        },
      ],
    )

    const chat = makeMirror()
    chat.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    chat.apply({ type: 'item.completed', item }, 2)
    chat.apply({ type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1005 }, 3)

    const turn = chat
      .history()
      .items.find((one): one is Extract<ChatItem, { kind: 'turn' }> => one.kind === 'turn')!
    expect(turn.files).toEqual([
      { path: 'src/a.ts', added: 1, removed: 0 },
      { path: 'src/b.ts', added: 1, removed: 0, created: true },
      { path: 'secrets.env', added: 1, removed: 1 },
    ])
  })

  it('restores shortened multi-file rows cleanly via shortened() and whole()', () => {
    const shortItem: Item = {
      id: 'fc-s',
      turnId: 't1',
      type: 'file_change',
      status: 'completed',
      path: '/w/app/src/a.ts',
      text: MULTI_DIFF,
      shortened: { text: 10_000 },
      createdAt: 1000,
    }
    const chat = makeMirror()
    chat.replay([
      {
        seq: 1,
        event: {
          type: 'turn.started',
          turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
        },
      },
      { seq: 2, event: { type: 'item.completed', item: shortItem } },
      {
        seq: 3,
        event: { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1005 },
      },
    ])
    expect(chat.shortened('turn:t1', 'secrets.env')).toEqual([{ row: 'fc-s:file:2', item: 'fc-s' }])
    const fullItem: Item = {
      ...shortItem,
      shortened: undefined,
      text: MULTI_DIFF.replace('+KEY=new', '+KEY=restored'),
    }
    chat.whole('fc-s:file:2', fullItem)
    const secretRow = chat.history().items.find((i) => i.id === 'fc-s:file:2')
    expect(secretRow?.kind === 'tool' && secretRow.more).toBeUndefined()
    expect(secretRow?.kind === 'tool' && secretRow.hunks?.[0]?.lines).toContain('+KEY=restored')
  })
})
