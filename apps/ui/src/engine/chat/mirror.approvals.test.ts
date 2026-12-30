import type { ChatItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { chatRowsOf } from '../../chat/rows'
import { PRODUCT_NAME } from '../../product'
import type { DomainEvent, Item } from '../core/dev'
import {
  approvalRequested,
  approvalResolved,
  eventLog,
  itemCompleted,
  itemOf,
  itemStarted,
  turnCompleted,
  turnStarted,
} from './chat.test-support'
import { toolRows } from './items'
import { askIdOf, ChatMirror } from './mirror'
import { createWaiting } from './waiting'

const SETUP = { agent: 'codex', model: 'gpt-5', effort: 'high', mode: 'ask' } as const
const makeMirror = (cwd = '/w/app', now = () => 5000) => new ChatMirror({ cwd, setup: SETUP, now })

const applyAll = (events: DomainEvent[], chat = makeMirror(), startSeq = 1) => {
  events.forEach((event, idx) => chat.apply(event, startSeq + idx))
  return chat
}
const replayAll = (events: DomainEvent[]) => {
  const chat = makeMirror()
  chat.replay(eventLog(events))
  return chat
}

const SINGLE_DIFF = '--- a/a.ts\n+++ a/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n'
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

const fileChange = (id: string, over: Partial<Item> = {}) =>
  itemOf({
    id,
    type: 'file_change',
    path: '/w/app/a.ts',
    text: SINGLE_DIFF,
    createdAt: 1001,
    ...over,
  })

const cmdStart = (id: string, command: string) =>
  itemStarted({ id, type: 'command', command, createdAt: 1001 })
const cmdAsk = (id: string, command: string, createdAt = 1002) =>
  approvalRequested({ id, kind: 'command', command, createdAt })

describe('S052: Codex edit approvals match their file_change step by item id', () => {
  it('binds approval with no path to the open file_change step and avoids a duplicate nameless row', () => {
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-1')),
      approvalRequested({ id: 'fc-1', kind: 'file_change', createdAt: 1002 }),
    ])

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

    chat.settleApproval('fc-1', true)
    applyAll([approvalResolved('fc-1', 1003), itemCompleted(fileChange('fc-1'))], chat, 4)

    const done = chat.history().items
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ id: 'fc-1', state: 'done', detail: 'a.ts' })
  })

  it('matches by item id when approval.requested arrives before item.started', () => {
    const chat = applyAll([
      turnStarted(),
      approvalRequested({ id: 'fc-1', kind: 'file_change', createdAt: 1001 }),
      itemStarted(fileChange('fc-1', { createdAt: 1002 })),
    ])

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
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-multi', { path: '/w/app/src/a.ts', text: MULTI_DIFF })),
      approvalRequested({ id: 'fc-multi', kind: 'file_change', createdAt: 1002 }),
    ])

    const items = chat.history().items
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      id: 'fc-multi',
      state: 'asking',
      full: 'src/a.ts\nsrc/b.ts\nsecrets.env',
    })
    expect(chat.approvalOf('fc-multi')).toBe('fc-multi')

    chat.settleApproval('fc-multi', false)
    expect(chat.history().items.every((r) => r.kind === 'tool' && r.state === 'denied')).toBe(true)
  })
})

describe('the files an edit asks about', () => {
  it('names a moved file by both names, and an empty one', () => {
    const text = [
      'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b',
      'diff --git a/from.ts b/to.ts\n--- a/from.ts\n+++ b/to.ts',
      'diff --git a/empty.ts b/empty.ts\n--- a/empty.ts\n+++ /dev/null',
    ].join('\n')
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-moved', { path: 'a.ts', text })),
      approvalRequested({ id: 'fc-moved', kind: 'file_change', createdAt: 1002 }),
    ])
    expect(chat.history().items[0]).toMatchObject({ full: 'a.ts\nfrom.ts\nto.ts\nempty.ts' })
  })
})

describe('a step told before its ask, which says less', () => {
  it('shows the command that is asked for, not the title of the step', () => {
    const asked = 'npm install left-pad\n/repo/a.ts'
    const chat = applyAll([turnStarted(), cmdStart('c1', 'npm'), cmdAsk('c1', asked)])
    expect(chat.history().items).toHaveLength(1)
    expect(chat.history().items[0]).toMatchObject({
      id: 'c1',
      state: 'asking',
      detail: 'npm install left-pad …',
      full: asked,
    })
    chat.settleApproval('c1', true)
    expect(chat.history().items[0]).toMatchObject({ state: 'running', detail: 'npm' })
    expect(chat.history().items[0]).not.toHaveProperty('full')
  })

  it('names the file that only the ask has', () => {
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-1', { path: '', text: '' })),
      approvalRequested({ id: 'fc-1', kind: 'file_change', path: '/etc/hosts', createdAt: 1002 }),
    ])
    expect(chat.history().items[0]).toMatchObject({ state: 'asking', detail: '/etc/hosts' })
  })

  it('names a file outside the folder once', () => {
    const outside = '/home/k/settings.json'
    const text = '--- a/home/k/settings.json\n+++ b/home/k/settings.json\n@@ -1 +1 @@\n-a\n+b\n'
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-1', { path: outside, text })),
      approvalRequested({ id: 'fc-1', kind: 'file_change', path: outside, createdAt: 1002 }),
    ])
    expect(chat.history().items[0]).toMatchObject({ state: 'asking', detail: outside })
    expect(chat.history().items[0]).not.toHaveProperty('full')
  })

  it.each([
    ['a.ts', undefined],
    ['/w/app/a.ts', undefined],
    ['/etc', 'a.ts\n/etc'],
    ['Delete file: a.ts', 'a.ts\nDelete file: a.ts'],
    ['a.ts, /etc/hosts', 'a.ts\n/etc/hosts'],
  ])('names what an edit asks for besides its file: %s', (path, full) => {
    const chat = applyAll([
      turnStarted(),
      itemStarted(fileChange('fc-1')),
      approvalRequested({ id: 'fc-1', kind: 'file_change', path, createdAt: 1002 }),
    ])
    const [row] = chat.history().items
    expect(row).toMatchObject({ id: 'fc-1', state: 'asking', detail: 'a.ts' })
    expect(row && 'full' in row ? row.full : undefined).toBe(full)
  })
})

describe('S053: a second Codex approval reusing the same id shows again', () => {
  it('reopens the approval on the live command row after an earlier Allow + resolve', () => {
    const chat = applyAll([
      turnStarted(),
      cmdStart('cmd-1', 'npm test'),
      cmdAsk('cmd-1', 'npm test', 1002),
      // Duplicate while still open is ignored.
      cmdAsk('cmd-1', 'npm test', 1003),
    ])
    expect(chat.history().items).toHaveLength(1)

    chat.settleApproval('cmd-1', true)
    chat.apply(approvalResolved('cmd-1', 1004), 5)
    expect(chat.history().items[0]).toMatchObject({ id: 'cmd-1', state: 'running' })
    expect(chat.approvalOf('cmd-1')).toBeUndefined()

    chat.apply(cmdAsk('cmd-1', 'npm test', 1010), 6)
    const retried = chat.history().items
    expect(retried).toHaveLength(1)
    expect(retried[0]).toMatchObject({ id: 'cmd-1', state: 'asking', detail: 'npm test' })
    expect(chat.approvalOf('cmd-1')).toBe('cmd-1')
    expect(askIdOf(retried[0]!)).toBe('cmd-1')
  })

  it('gives a fresh card if the previous step has already ended before the reused id is asked again', () => {
    const chat = applyAll([turnStarted(), cmdStart('cmd-1', 'ls'), cmdAsk('cmd-1', 'ls', 1002)])
    chat.settleApproval('cmd-1', true)
    applyAll(
      [
        approvalResolved('cmd-1', 1003),
        itemCompleted({
          id: 'cmd-1',
          type: 'command',
          status: 'failed',
          command: 'ls',
          exitCode: 1,
          createdAt: 1001,
        }),
        cmdAsk('cmd-1', 'ls', 1010),
      ],
      chat,
      4,
    )

    const items = chat.history().items
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'cmd-1', state: 'failed' })
    expect(items[1]).toMatchObject({ id: 'ask:cmd-1', state: 'asking', detail: 'ls' })
    expect(chat.approvalOf('ask:cmd-1')).toBe('cmd-1')
  })

  it('says a command once where the agent gives it as its own reason', () => {
    const asked = (reason: string) =>
      applyAll([
        turnStarted(),
        approvalRequested({ id: 'a', kind: 'command', command: 'ls', reason, createdAt: 1 }),
      ]).history().items[0]
    expect(asked('ls')).not.toHaveProperty('output')
    expect(asked('Look at the folder')).toMatchObject({ output: 'Look at the folder' })
  })

  it('replays a retried approval with resolvedAt cleanly onto the live command row', () => {
    const chat = replayAll([
      turnStarted(),
      cmdStart('cmd-1', 'npm test'),
      cmdAsk('cmd-1', 'npm test', 1002),
      approvalResolved('cmd-1', 1004),
      cmdAsk('cmd-1', 'npm test', 1010),
    ])
    const items = chat.history().items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'cmd-1', state: 'asking', detail: 'npm test' })
    expect(chat.approvalOf('cmd-1')).toBe('cmd-1')
  })
})

describe('S055: re-announced sub-agent approvals stay visible after turn end & helpers route to Waiting', () => {
  it('moves a re-announced standalone approval after a finished turn to the end (matching replay)', () => {
    const events: DomainEvent[] = [
      turnStarted(),
      itemCompleted({ id: 'u1', type: 'message', role: 'user', text: 'Run helper' }),
      cmdAsk('sub-req-1', 'rm -f tmp.log', 1001),
      itemCompleted({
        id: 'm1',
        type: 'message',
        role: 'assistant',
        text: 'I started a background agent.',
        createdAt: 1002,
      }),
      turnCompleted('t1', 'completed', 1003),
      approvalResolved('sub-req-1', 1004),
      cmdAsk('sub-req-1', 'rm -f tmp.log', 1005),
    ]

    const live = applyAll(events)
    const replayed = replayAll(events)
    const expected = { id: 'ask:sub-req-1', state: 'asking', detail: 'rm -f tmp.log' }

    expect(live.history().items.at(-1)).toMatchObject(expected)
    expect(replayed.history().items.at(-1)).toMatchObject(expected)
    expect(live.approvalOf('ask:sub-req-1')).toBe('sub-req-1')

    const last = chatRowsOf(live.history().items).rows.at(-1)!
    expect(last.kind).toBe('steps')
    if (last.kind === 'steps') {
      expect(last.items[0]).toMatchObject({ id: 'ask:sub-req-1', state: 'asking' })
    }
  })

  it('ends what helpers were allowed with the last of them, when they went on after the turn', () => {
    const helper = (id: string, state: 'running' | 'completed' | 'interrupted') =>
      itemCompleted({
        id,
        type: 'tool_call',
        subagent: { id: `sub-${id}`, name: 'Scout', state, background: true },
      })
    const chat = applyAll([
      turnStarted(),
      itemCompleted({ id: 'u1', type: 'message', role: 'user', text: 'Run helpers' }),
      helper('h1', 'running'),
      helper('h2', 'running'),
      turnCompleted('t1', 'completed', 1003),
      cmdAsk('r1', 'node a.mjs', 1004),
      cmdAsk('r2', 'node b.mjs', 1005),
      cmdAsk('r3', 'node c.mjs', 1006),
      approvalResolved('r1', 1007),
      approvalResolved('r2', 1008),
    ])
    const states = () =>
      ['r1', 'r2', 'r3'].map((id) => {
        const row = chat.history().items.find((one) => one.id === `ask:${id}`)
        return row?.kind === 'tool' ? row.state : undefined
      })
    expect(states()).toEqual(['running', 'running', 'asking'])
    chat.apply(helper('h1', 'interrupted'), 11)
    // Nothing says whose they are: another helper may still be at it.
    expect(states()).toEqual(['running', 'running', 'asking'])
    chat.apply(helper('h2', 'interrupted'), 12)
    // One still open waits for the server, which takes it back.
    expect(states()).toEqual(['done', 'done', 'asking'])
    chat.apply(approvalResolved('r3', 1009), 13)
    expect(states()).toEqual(['done', 'done', 'done'])
    expect(chat.history().info.doing ?? '').toBe('')
  })

  it('leaves what helpers were allowed to the end of a turn that goes on', () => {
    const helper = (state: 'running' | 'completed') =>
      itemCompleted({
        id: 'h1',
        type: 'tool_call',
        subagent: { id: 'sub-1', name: 'Scout', state, background: true },
      })
    const chat = applyAll([
      turnStarted(),
      helper('running'),
      cmdAsk('r1', 'node a.mjs', 1004),
      approvalResolved('r1', 1007),
      helper('completed'),
    ])
    const state = () => {
      const row = chat.history().items.find((one) => one.id === 'ask:r1')
      return row?.kind === 'tool' ? row.state : undefined
    }
    expect(state()).toBe('running')
    chat.apply(turnCompleted('t1', 'completed', 1010), 6)
    expect(state()).toBe('done')
  })

  it('proves upstream helper attention routes to Waiting for a running helper even after parent turn ends', () => {
    const waiting = createWaiting({ cwdOf: () => '/w/app' })
    waiting.heard(
      't1',
      itemStarted({
        id: 'agent-1',
        type: 'tool_call',
        subagent: {
          id: 'sub-1',
          name: 'Scout',
          description: 'Inspect repo',
          state: 'running',
          threadId: 'child-1',
          attention: 'approval',
        },
      }),
    )
    waiting.heard('t1', turnCompleted('t1', 'completed', 1005))
    expect(waiting.of('t1')).toMatchObject([
      { id: 'helper:agent-1', kind: 'approval', helper: 'agent-1', text: 'Scout: Inspect repo' },
    ])
  })
})

describe('S056: app-ask- approvals survive turn.completed and thread.error until explicitly resolved', () => {
  it('keeps app-ask- open across turn.completed, thread.error, and replay, closing only on approval.resolved', () => {
    const events: DomainEvent[] = [
      turnStarted(),
      approvalRequested({
        id: 'app-ask-sched-1',
        kind: 'permissions',
        reason: 'Create daily backup schedule',
      }),
      turnCompleted('t1', 'completed', 1002),
      { type: 'thread.error', threadId: 't1', message: 'Transient error' },
    ]

    const live = applyAll(events)
    const replayed = replayAll(events)
    for (const chat of [live, replayed]) {
      expect(chat.history().items.find((i) => i.id === 'ask:app-ask-sched-1')).toMatchObject({
        id: 'ask:app-ask-sched-1',
        state: 'asking',
      })
      expect(chat.approvalOf('ask:app-ask-sched-1')).toBe('app-ask-sched-1')
    }

    const resolved = approvalResolved('app-ask-sched-1', 1010)
    live.apply(resolved, 5)
    expect(live.history().items.find((i) => i.id === 'ask:app-ask-sched-1')).toMatchObject({
      state: 'done',
    })
    expect(live.approvalOf('ask:app-ask-sched-1')).toBeUndefined()

    expect(
      replayAll([...events, resolved])
        .history()
        .items.find((i) => i.id === 'ask:app-ask-sched-1'),
    ).toBeUndefined()
  })

  it('still denies ordinary agent approvals when a turn ends', () => {
    const chat = applyAll([
      turnStarted(),
      cmdAsk('ordinary-1', 'echo hi', 1001),
      turnCompleted('t1', 'completed', 1002),
    ])
    expect(chat.history().items.find((i) => i.id === 'ask:ordinary-1')).toMatchObject({
      state: 'denied',
    })
    expect(chat.approvalOf('ask:ordinary-1')).toBeUndefined()
  })
})

describe('S077: multi-file file_change expands to one row per file', () => {
  it('splits a multi-file diff into per-file rows with isolated hunks, counts and turn files', () => {
    const item = fileChange('fc-1', {
      path: '/w/app/src/a.ts',
      text: MULTI_DIFF,
      linesAdded: 3,
      linesRemoved: 1,
      createdAt: 1000,
    })
    const expectedFiles = [
      { path: 'src/a.ts', added: 1, removed: 0 },
      { path: 'src/b.ts', added: 1, removed: 0, created: true },
      { path: 'secrets.env', added: 1, removed: 1 },
    ]
    const rows = toolRows('fc-1', item, '/w/app')
    expect(rows).toHaveLength(3)
    expect(rows.map((r) => ({ id: r.id, title: r.title, detail: r.detail, file: r.file }))).toEqual(
      [
        { id: 'fc-1', title: 'Edit', detail: 'src/a.ts', file: expectedFiles[0] },
        { id: 'fc-1:file:1', title: 'Write', detail: 'src/b.ts', file: expectedFiles[1] },
        { id: 'fc-1:file:2', title: 'Edit', detail: 'secrets.env', file: expectedFiles[2] },
      ],
    )

    const chat = applyAll([
      turnStarted(),
      itemCompleted(item),
      turnCompleted('t1', 'completed', 1005),
    ])
    const turn = chat
      .history()
      .items.find((one): one is Extract<ChatItem, { kind: 'turn' }> => one.kind === 'turn')!
    expect(turn.files).toEqual(expectedFiles)
  })

  it('restores shortened multi-file rows cleanly via shortened() and whole()', () => {
    const shortItem = fileChange('fc-s', {
      path: '/w/app/src/a.ts',
      text: MULTI_DIFF,
      shortened: { text: 10_000 },
      createdAt: 1000,
    })
    const chat = replayAll([
      turnStarted(),
      itemCompleted(shortItem),
      turnCompleted('t1', 'completed', 1005),
    ])
    expect(chat.shortened('turn:t1', 'secrets.env')).toEqual([{ row: 'fc-s:file:2', item: 'fc-s' }])
    chat.whole('fc-s:file:2', {
      ...shortItem,
      shortened: undefined,
      text: MULTI_DIFF.replace('+KEY=new', '+KEY=restored'),
    })
    const secretRow = chat.history().items.find((i) => i.id === 'fc-s:file:2')
    expect(secretRow?.kind === 'tool' && secretRow.more).toBeUndefined()
    expect(secretRow?.kind === 'tool' && secretRow.hunks?.[0]?.lines).toContain('+KEY=restored')
  })

  describe('a patch whose middle files the log left out', () => {
    const section = (name: string) =>
      [`--- a/${name}.ts`, `+++ b/${name}.ts`, '@@ -1,1 +1,2 @@', ' kept', `+new in ${name}`].join(
        '\n',
      )
    const patch = (...names: string[]) => names.map(section).join('\n')
    const whole = fileChange('fc-m', { path: '', text: patch('a', 'b', 'c', 'd') })
    const events = [
      turnStarted(),
      itemCompleted({ ...whole, text: patch('a', 'd'), shortened: { text: 9_000 } }),
      turnCompleted('t1', 'completed', 1005),
    ]
    const rowsOf = (chat: ChatMirror) =>
      chat
        .history()
        .items.flatMap((one) =>
          one.kind === 'tool' ? [[one.file?.path, one.hunks?.[0]?.lines.at(-1), one.more]] : [],
        )
    const each = ['a', 'b', 'c', 'd'].map((name) => [`${name}.ts`, `+new in ${name}`, undefined])

    it('shows each file its own lines, and the files left out, once a row is opened', () => {
      const chat = replayAll(events)
      const [{ row, item }] = chat.shortened('turn:t1', 'd.ts') as [{ row: string; item: string }]
      expect(item).toBe('fc-m')
      chat.whole(row, whole)
      expect(rowsOf(chat)).toEqual(each)
      expect(new Set(chat.history().items.map((one) => one.id)).size).toBe(
        chat.history().items.length,
      )
    })

    it('does so on an older page too', () => {
      const chat = replayAll([turnStarted('t2'), turnCompleted('t2', 'completed', 2005)])
      chat.join(replayAll(events))
      chat.whole(chat.shortened('turn:t1', 'd.ts')[0]!.row, whole)
      expect(rowsOf(chat)).toEqual(each)
    })
  })
})

describe('a question the app was closed over', () => {
  const command = { id: 'c1', type: 'command' as const, command: 'node build.mjs' }
  const change = fileChange('fc-1')
  const asks = [
    cmdAsk('c1', command.command),
    approvalRequested({ id: 'q1', kind: 'file_change', path: change.path!, createdAt: 1002 }),
  ]
  // What the server writes at its next start (store.ts, recoverInterruptedThreads).
  const restart: DomainEvent[] = [
    { type: 'approval.resolved', id: 'c1' },
    { type: 'approval.resolved', id: 'q1' },
    turnCompleted('t1', 'interrupted'),
    {
      type: 'thread.error',
      threadId: 'th-1',
      message: `Turn interrupted: ${PRODUCT_NAME} restarted. Send a new message to continue.`,
    },
  ]
  const ended = [
    itemCompleted({ ...command, status: 'failed' }),
    itemCompleted({ ...change, status: 'failed' }),
  ]
  const states = (chat: ChatMirror) =>
    chat.history().items.flatMap((item) => (item.kind === 'tool' ? [item.state] : []))

  it('leaves steps that were not allowed, not steps that look done', () => {
    // As it is told, and as the server sends the log: each step where it began, as it ended.
    const begun = [itemStarted(command), itemStarted(change)]
    const told = [turnStarted(), ...begun, ...asks, ...ended, ...restart]
    expect(states(replayAll(told))).toEqual(['denied', 'denied'])
    expect(states(applyAll(told))).toEqual(['denied', 'denied'])
    const folded = [turnStarted(), ...ended, ...asks, ...restart]
    expect(states(replayAll(folded))).toEqual(['denied', 'denied'])
  })

  it('says nothing of a step that was allowed before', () => {
    const answered: DomainEvent = { type: 'approval.resolved', id: 'c1', resolvedAt: 1003 }
    const log = [turnStarted(), ended[0]!, asks[0]!, answered, ...restart.slice(2)]
    expect(states(replayAll(log))).toEqual(['done'])
  })

  it('says nothing of an answered step in a log from before answers had their time', () => {
    const answered: DomainEvent = { type: 'approval.resolved', id: 'c1' }
    const after = itemCompleted({ ...command, id: 'c2', command: 'node lint.mjs' })
    // The turn went on after the answer, so there was one.
    const went = [turnStarted(), ended[0]!, asks[0]!, answered, after, ...restart.slice(2)]
    expect(states(replayAll(went))).toEqual(['failed', 'done'])
    // Nothing came after it, but the step itself did something.
    const failed = itemCompleted({ ...command, status: 'failed', exitCode: 1, text: '3 failed' })
    const last = [turnStarted(), failed, asks[0]!, answered, ...restart.slice(2)]
    expect(states(replayAll(last))).not.toContain('denied')
    const cut = itemCompleted({ ...command, status: 'failed', text: 'Building' })
    const output = [turnStarted(), cut, asks[0]!, answered, ...restart.slice(2)]
    expect(states(replayAll(output))).not.toContain('denied')
  })
})
