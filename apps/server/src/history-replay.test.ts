import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { ChatMirror } from '../../ui/src/engine/chat/mirror.js'
import { emptyThread, reduceEventLog, threadItems } from '../../ui/src/engine/lib/thread-store.js'
import { compactHistoryReplay } from './history-replay.js'
import { Store } from './store.js'

const item = (id: string, text: string, status: Item['status'] = 'started'): Item => ({
  id,
  turnId: 'turn-1',
  type: 'message',
  role: 'assistant',
  status,
  text,
  createdAt: 1,
})

function entries(events: DomainEvent[]): Array<{ seq: number; event: DomainEvent }> {
  return events.map((event, index) => ({ seq: index + 1, event }))
}

describe('a turn’s change after a restart', () => {
  it('keeps each ended turn’s own change, so its card reads the same from a reloaded store', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'history-replay-diff-'))
    const file = path.join(dir, 'events.db')
    const edit = ['--- a/src/app.js', '+++ b/src/app.js', '@@ -2 +2 @@', '-b', '+B'].join('\n')
    // What the turn really changed, as the server works it out from its checkpoint after the
    // turn ended: more than the one call the agent reported.
    const checkpoint = [
      'diff --git a/src/app.js b/src/app.js',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,3 +1,3 @@',
      '-a',
      '-b',
      '-c',
      '+A',
      '+B',
      '+C',
    ].join('\n')
    const turn = (id: string, createdAt: number): DomainEvent => ({
      type: 'turn.started',
      turn: { id, threadId: 'thread-1', status: 'running', createdAt },
    })
    try {
      const store = new Store(file)
      store.addProject('/repo')
      store.addThread({ id: 'thread-1', projectPath: '/repo', provider: 'codex', title: 'T' })
      for (const event of [
        turn('t1', 1),
        {
          type: 'item.completed',
          item: {
            id: 'f1',
            turnId: 't1',
            type: 'file_change',
            status: 'completed',
            path: 'src/app.js',
            text: edit,
            createdAt: 2,
          },
        },
        { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 3 },
        { type: 'diff.updated', turnId: 't1', diff: checkpoint },
        turn('t2', 4),
        // A streamed answer: its start and end are one item, which the replay folds.
        { type: 'item.started', item: { ...item('m2', ''), turnId: 't2' } },
        { type: 'item.delta', turnId: 't2', itemId: 'm2', textDelta: 'Done' },
        {
          type: 'item.completed',
          item: { ...item('m2', 'Done', 'completed'), turnId: 't2' },
        },
        { type: 'turn.completed', turnId: 't2', status: 'completed', completedAt: 5 },
      ] satisfies DomainEvent[])
        store.append('thread-1', event)
      store.close()

      const reloaded = new Store(file)
      const replay = compactHistoryReplay(reloaded.history('thread-1'))
      reloaded.close()
      const chat = new ChatMirror({
        cwd: '/repo',
        setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
        now: () => 10,
      })
      chat.replay(replay)
      const card = chat.history().items.find((one) => one.kind === 'turn' && one.id === 'turn:t1')
      expect(card).toMatchObject({ files: [{ path: 'src/app.js', added: 3, removed: 3 }] })
      const row = chat.history().items.find((one) => one.kind === 'tool')
      expect(row).toMatchObject({ file: { path: 'src/app.js', added: 3, removed: 3 } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('history replay compaction', () => {
  it('orders late-imported old turns before retaining the latest plan and diff', () => {
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'local', threadId: 'thread', status: 'running', createdAt: 20 },
      },
      { type: 'diff.updated', turnId: 'local', diff: 'latest diff' },
      { type: 'plan.updated', turnId: 'local', steps: [{ text: 'Latest plan', status: 'done' }] },
      { type: 'turn.completed', turnId: 'local', status: 'completed' },
      {
        type: 'turn.started',
        turn: { id: 'import:old', threadId: 'thread', status: 'running', createdAt: 10 },
      },
      { type: 'diff.updated', turnId: 'import:old', diff: 'draft old diff' },
      { type: 'diff.updated', turnId: 'import:old', diff: 'old diff' },
      { type: 'plan.updated', turnId: 'import:old', steps: [{ text: 'Old plan', status: 'done' }] },
      { type: 'turn.completed', turnId: 'import:old', status: 'completed' },
    ])
    const compacted = compactHistoryReplay(history)
    expect(
      compacted.filter(({ event }) => event.type === 'diff.updated').at(-1)?.event,
    ).toMatchObject({ diff: 'latest diff' })
    expect(
      compacted.filter(({ event }) => event.type === 'plan.updated').at(-1)?.event,
    ).toMatchObject({ steps: [{ text: 'Latest plan', status: 'done' }] })
    expect(compacted.at(-1)?.seq).toBe(history.at(-1)?.seq)
  })

  it('replays the same thread without superseded deltas, diffs, plans, or usage', () => {
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
      },
      { type: 'item.started', item: item('reply', '') },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'reply', textDelta: 'Hello ' },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'reply', textDelta: 'world' },
      { type: 'diff.updated', turnId: 'turn-1', diff: 'old diff' },
      { type: 'diff.updated', turnId: 'turn-1', diff: 'final diff' },
      { type: 'plan.updated', turnId: 'turn-1', steps: [{ text: 'Old', status: 'pending' }] },
      { type: 'plan.updated', turnId: 'turn-1', steps: [{ text: 'Final', status: 'done' }] },
      {
        type: 'usage.updated',
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
          totalTokens: 2,
          // Running totals: the later report replaces this one.
          cumulative: true,
        },
      },
      {
        type: 'usage.updated',
        usage: {
          inputTokens: 2,
          cachedInputTokens: 0,
          outputTokens: 2,
          reasoningTokens: 0,
          totalTokens: 4,
          cumulative: true,
        },
      },
      { type: 'item.completed', item: item('reply', '', 'completed') },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'reply', textDelta: ' ignored' },
      { type: 'item.started', item: item('reply', 'revived') },
      { type: 'turn.completed', turnId: 'turn-1', status: 'completed', completedAt: 2 },
    ])

    const compacted = compactHistoryReplay(history)
    const original = reduceEventLog(emptyThread, history)
    const replayed = reduceEventLog(emptyThread, compacted)

    expect(replayed).toEqual(original)
    expect(threadItems(replayed)[0]?.text).toBe('Hello world')
    expect(compacted.map(({ event }) => event.type)).toEqual([
      'turn.started',
      'item.completed',
      'diff.updated',
      'plan.updated',
      'usage.updated',
      'turn.completed',
    ])
  })

  it('keeps the tasks as the newest prompt found them, so what was finished by then stays out', () => {
    const turn = (id: string): DomainEvent => ({
      type: 'turn.started',
      turn: { id, threadId: 'thread-1', status: 'running', createdAt: 1 },
    })
    const prompt = (id: string, turnId: string): DomainEvent => ({
      type: 'item.completed',
      item: { ...item(id, id, 'completed'), turnId, role: 'user' },
    })
    const plan = (turnId: string, done: number, of: number): DomainEvent => ({
      type: 'plan.updated',
      turnId,
      steps: Array.from({ length: of }, (_, at) => ({
        text: `Task ${at}`,
        status: at < done ? 'done' : at === done ? 'running' : 'pending',
      })),
    })
    const history = entries([
      turn('turn-1'),
      prompt('first', 'turn-1'),
      plan('turn-1', 1, 4),
      plan('turn-1', 3, 4),
      { type: 'turn.completed', turnId: 'turn-1', status: 'completed', completedAt: 2 },
      turn('turn-2'),
      prompt('second', 'turn-2'),
      plan('turn-2', 3, 5),
      plan('turn-2', 4, 5),
      // The agent went on by itself.
      { type: 'turn.completed', turnId: 'turn-2', status: 'completed', completedAt: 3 },
      turn('turn-3'),
      plan('turn-3', 4, 6),
      plan('turn-3', 5, 6),
    ])
    const compacted = compactHistoryReplay(history)
    expect(
      compacted.flatMap(({ event }) =>
        event.type === 'plan.updated' ? [`${event.turnId}: ${event.steps.length}`] : [],
      ),
    ).toEqual(['turn-1: 4', 'turn-3: 6'])
    for (const log of [history, compacted]) {
      const chat = new ChatMirror({ cwd: '/repo', setup: {} as never })
      chat.replay(log)
      expect(chat.info.tasks.map(({ text, state }) => `${text} ${state}`)).toEqual([
        'Task 3 done',
        'Task 4 done',
        'Task 5 running',
      ])
    }

    // And it goes on by itself once more, with no change of its list yet.
    const onward = entries([
      ...history.map(({ event }) => event),
      { type: 'turn.completed', turnId: 'turn-3', status: 'completed', completedAt: 4 },
      turn('turn-4'),
      { type: 'item.completed', item: { ...item('on', 'on', 'completed'), turnId: 'turn-4' } },
    ])
    for (const log of [onward, compactHistoryReplay(onward)]) {
      const chat = new ChatMirror({ cwd: '/repo', setup: {} as never })
      chat.replay(log)
      expect(chat.info.tasks.at(-1)).toEqual({ text: 'Task 5', state: 'running' })
    }
  })

  it('leaves delta-first recovery sequences exact', () => {
    const tail = entries([
      { type: 'item.delta', turnId: 'turn-1', itemId: 'late', textDelta: 'first' },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'late', textDelta: ' second' },
    ])

    expect(compactHistoryReplay(tail)).toEqual(tail)
  })

  it('keeps the last context reading when a token-only report follows it', () => {
    const report = (totalTokens: number, contextWindow?: number): DomainEvent => ({
      type: 'usage.updated',
      usage: {
        inputTokens: totalTokens,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens,
        ...(contextWindow === undefined ? {} : { contextWindow }),
      },
    })
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
      },
      report(40_000, 200_000),
      // ACP sends the prompt's token counts apart from its context reading.
      report(1_200),
      { type: 'turn.completed', turnId: 'turn-1', status: 'completed', completedAt: 2 },
      report(1_300),
    ])

    const live = reduceEventLog(emptyThread, history)
    expect(live.usage?.contextWindow).toBe(200_000)
    expect(reduceEventLog(emptyThread, compactHistoryReplay(history)).usage).toEqual(live.usage)
  })

  it("keeps every turn's token counts, which a client adds up", () => {
    // As Claude Code reports a turn: the turn's own counts, then a context reading of
    // its own with no counts (adapter-claude-code toUsage and contextUsage).
    const counts = (inputTokens: number, outputTokens: number, costUsd: number): DomainEvent => ({
      type: 'usage.updated',
      usage: {
        inputTokens,
        cachedInputTokens: 50_000,
        outputTokens,
        reasoningTokens: 0,
        totalTokens: inputTokens + 50_000 + outputTokens,
        costUsd,
      },
    })
    const reading = (totalTokens: number): DomainEvent => ({
      type: 'usage.updated',
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens,
        contextWindow: 1_000_000,
      },
    })
    const turn = (id: string, reports: DomainEvent[]): DomainEvent[] => [
      { type: 'turn.started', turn: { id, threadId: 'thread-1', status: 'running', createdAt: 1 } },
      ...reports,
      { type: 'turn.completed', turnId: id, status: 'completed', completedAt: 2 },
    ]
    const history = entries([
      ...turn('turn-1', [counts(4, 141, 0.11), reading(34_026)]),
      ...turn('turn-2', [counts(6, 197, 0.02), reading(34_176)]),
      ...turn('turn-3', [counts(1, 5, 0.01), reading(34_300)]),
    ])
    const spent = (list: Array<{ event: DomainEvent }>) =>
      list.reduce(
        (sum, { event }) =>
          event.type === 'usage.updated'
            ? {
                in: sum.in + event.usage.inputTokens,
                out: sum.out + event.usage.outputTokens,
                cost: sum.cost + (event.usage.costUsd ?? 0),
              }
            : sum,
        { in: 0, out: 0, cost: 0 },
      )

    const compacted = compactHistoryReplay(history)

    expect(spent(compacted)).toEqual(spent(history))
    // The context readings are snapshots: only the last one stays.
    expect(
      compacted.filter(({ event }) => event.type === 'usage.updated' && event.usage.contextWindow),
    ).toHaveLength(1)
    expect(reduceEventLog(emptyThread, compacted)).toEqual(reduceEventLog(emptyThread, history))
  })

  it('leaves an already-final replay exact', () => {
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
      },
      { type: 'item.completed', item: item('reply', 'Done', 'completed') },
      { type: 'diff.updated', turnId: 'turn-1', diff: 'final diff' },
      { type: 'plan.updated', turnId: 'turn-1', steps: [{ text: 'Done', status: 'done' }] },
      {
        type: 'usage.updated',
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
          totalTokens: 2,
        },
      },
      { type: 'turn.completed', turnId: 'turn-1', status: 'completed', completedAt: 2 },
    ])

    expect(compactHistoryReplay(history)).toEqual(history)
  })

  it('keeps the durable tail sequence when a running item is compacted', () => {
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
      },
      { type: 'item.started', item: item('reply', '') },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'reply', textDelta: 'Hello ' },
      { type: 'item.delta', turnId: 'turn-1', itemId: 'reply', textDelta: 'world' },
    ])

    const compacted = compactHistoryReplay(history)
    const durableSeq = compacted.at(-1)!.seq

    expect(reduceEventLog(emptyThread, compacted)).toEqual(reduceEventLog(emptyThread, history))
    expect(durableSeq).toBe(history.at(-1)!.seq)
    expect(history.filter(({ seq }) => seq > durableSeq)).toEqual([])
  })

  it('shrinks a realistic streamed replay by more than ninety percent', () => {
    const history = entries([
      {
        type: 'turn.started',
        turn: { id: 'turn-1', threadId: 'thread-1', status: 'running', createdAt: 1 },
      },
      { type: 'item.started', item: item('reply', '') },
      ...Array.from({ length: 1_000 }, (): DomainEvent => ({
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'reply',
        textDelta: 'x',
      })),
      ...Array.from({ length: 100 }, (_, index): DomainEvent => ({
        type: 'diff.updated',
        turnId: 'turn-1',
        diff: `diff ${index} ${'x'.repeat(1_000)}`,
      })),
      { type: 'item.completed', item: item('reply', 'x'.repeat(1_000), 'completed') },
      { type: 'turn.completed', turnId: 'turn-1', status: 'completed' },
    ])

    expect(JSON.stringify(compactHistoryReplay(history)).length).toBeLessThan(
      JSON.stringify(history).length / 10,
    )
  })
})
