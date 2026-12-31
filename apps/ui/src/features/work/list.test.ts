// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { ChatHelper, ChatItem, ScheduledChat } from '@yolren/contracts'
import type { Task } from '../../tasks'
import { asksOf } from '../subagents/asked'
import { endedByDay, FIRST_ROWS, gather, runningByChat, scheduledRuns, type Work } from './list'

const now = new Date(2026, 11, 30, 14, 0).getTime()
const HOUR = 3_600_000
const NO_ASKS = asksOf([])
const task = (id: string, chat: string, ended: number | undefined, more: Partial<Task> = {}) =>
  ({
    id,
    chat,
    command: id,
    from: `Chat ${chat}`,
    started: (ended ?? now) - 1000,
    ...(ended === undefined ? {} : { ended }),
    status: ended === undefined ? 'running' : 'done',
    output: [],
    ...more,
  }) satisfies Task
const helper = (item: string, at: number, more: Partial<ChatHelper> = {}): ChatHelper => ({
  item,
  at,
  state: 'running',
  ...more,
})
const all = (tasks: Task[], helpers: Record<string, ChatHelper[]> = {}) =>
  gather(tasks, new Map(Object.entries(helpers)), (chat) => `Chat ${chat}`)
const name = (one: Work) => one.helper?.item ?? one.task?.id ?? one.run!.name
const running = (work: Work[], here: string | null) =>
  runningByChat(work, here).map((group) => [group.from, group.work.map(name)])
const days = (work: Work[], here: string | null, asks = NO_ASKS, whole?: Set<string>) =>
  endedByDay(work, here, now, asks, whole).map((group) => [
    group.whose,
    group.day,
    group.rows.map((row) => ('helpers' in row ? row.helpers.map(name) : name(row))),
  ])

describe('what runs now', () => {
  it('stands by chat, the open one first, the newest first, what waits for you before it', () => {
    const work = all(
      [task('dev', 'x', undefined, { started: 5 }), task('db', 'y', undefined, { started: 99 })],
      {
        x: [
          helper('old', 1),
          helper('new', 9),
          helper('room', 10, { queued: true }),
          helper('asks', 2, { needs: 'approval' }),
        ],
        z: [helper('far', 50)],
      },
    )
    expect(running(work, 'x')).toEqual([
      ['Chat x', ['asks', 'new', 'dev', 'old', 'room']],
      ['Chat y', ['db']],
      ['Chat z', ['far']],
    ])
    expect(running(work, null)[1]).toEqual(['Chat y', ['db']])
  })

  it('has a chat with something that waits for you right after the open one', () => {
    const work = all([task('dev', 'x', undefined), task('db', 'y', undefined, { started: 99 })], {
      z: [helper('asks', 1, { needs: 'approval' })],
    })
    expect(running(work, 'x').map(([from]) => from)).toEqual(['Chat x', 'Chat z', 'Chat y'])
    expect(running(work, null).map(([from]) => from)[0]).toBe('Chat z')
  })

  it('has a workflow once, though it is a task of its chat and a row of it', () => {
    const flow = task('w1', 'x', undefined, { kind: 'workflow', item: 'call-1' })
    const row = helper('call-1', 5, { workflow: { total: 2, ended: 0, failed: 0 } })
    expect(running(all([flow], { x: [row] }), 'x')).toEqual([['Chat x', ['call-1']]])
    // Where the rows of its chat are not known, the task stands for it.
    expect(running(all([flow]), 'x')).toEqual([['Chat x', ['w1']]])
    expect(running(all([flow], { y: [row] }), 'x')).toEqual([
      ['Chat x', ['w1']],
      ['Chat y', ['call-1']],
    ])
  })
})

describe('the runs of schedules', () => {
  const started = { outcome: 'started' as const, due: 1, at: 7, chat: 'c' }
  const of = (state: 'running' | 'idle', more: Partial<ScheduledChat>) =>
    scheduledRuns(
      [
        { id: 's', name: 'Nightly', agent: 'codex', model: 'm', last: started, ...more },
      ] as ScheduledChat[],
      new Map([['c', { state }]]),
    )

  it('are those that go on, or wait for your go-ahead', () => {
    const run = { id: 's', chat: 'c', name: 'Nightly', agent: 'codex', model: 'm', at: 7 }
    expect(of('running', {})).toEqual([{ ...run, needs: false }])
    expect(of('idle', {})).toEqual([])
    // What its chat does after the run is no longer the schedule's.
    expect(of('running', { last: { ...started, over: true } })).toEqual([])
    const skipped = { outcome: 'skipped' as const, due: 1, at: 7, reason: 'late' as const }
    expect(of('running', { last: skipped })).toEqual([])
    const at = (state: 'running' | 'asking' | 'stopped') =>
      of('idle', { progress: { step: 2, of: 3, state, chat: 'c' } })
    expect(at('running')).toEqual([{ ...run, needs: false, step: 'Step 2 of 3' }])
    expect(at('asking')).toEqual([{ ...run, needs: true, step: 'Step 2 of 3' }])
    expect(at('stopped')).toEqual([])
  })

  it('stand under a line of their own', () => {
    const work = gather([task('dev', 'x', undefined)], new Map(), (chat) => chat, of('running', {}))
    expect(running(work, 'x')).toEqual([
      ['Chat x', ['dev']],
      ['Schedules', ['Nightly']],
    ])
  })
})

describe('what ended', () => {
  it('has a workflow once that an older version of the app kept without a word of what it is', () => {
    const at = now - 2 * HOUR
    const kept = (id: string, command: string, started = at + 4000) =>
      task(id, 'x', at + HOUR, { command, started, live: { threadId: 'x', taskId: id } })
    const flow = helper('call-1', at, {
      state: 'done',
      ms: HOUR,
      name: 'Workflow',
      task: 'Review the whole change',
    })
    const ends = (tasks: Task[]) => days(all(tasks, { x: [flow] }), 'x')
    expect(ends([kept('w1', 'Review the whole change')])).toEqual([
      ['This chat', 'Today', ['call-1']],
    ])
    // A command is none, nor is the run before it.
    expect(ends([kept('dev', 'pnpm dev')])[0]![2]).toHaveLength(2)
    expect(ends([kept('w0', 'Review the whole change', at - HOUR)])[0]![2]).toHaveLength(2)
  })

  it('stands by day, the open chat’s first', () => {
    const work = all(
      [
        task('older', 'x', now - 80 * HOUR),
        task('there', 'y', now - 2 * HOUR),
        task('yesterday', 'x', now - 20 * HOUR),
        task('early', 'x', now - 3 * HOUR),
        task('runs', 'x', undefined),
      ],
      { x: [helper('read', now - 2 * HOUR, { state: 'done', ms: HOUR })] },
    )
    expect(days(work, 'x')).toEqual([
      ['This chat', 'Today', ['read', 'early']],
      [undefined, 'Yesterday', ['yesterday']],
      [undefined, 'Sun, Dec 27', ['older']],
      ['Other chats', 'Today', ['there']],
    ])
    // With no chat open there is no other one.
    expect(days(work, null)[0]).toEqual([undefined, 'Today', ['read', 'there', 'early']])
  })

  it('has many subagents of one message in one row, and few of them each in its own', () => {
    const list = Array.from({ length: 7 }, (_, n) =>
      helper(`h${n}`, now - HOUR + n, { state: n === 1 ? 'failed' : 'done', ms: 10 }),
    )
    const said = (id: string) => ({ id, kind: 'user', at: 1, parts: [{ text: `Do ${id}` }] })
    const row = (one: ChatHelper) => ({ id: one.item, kind: 'tool', tool: 'agent', helper: one })
    const items = [said('m1'), ...list.slice(0, 4).map(row), said('m2'), ...list.slice(4).map(row)]
    const asks = asksOf(items as ChatItem[])
    const work = all([], { x: list })
    expect(days(work, 'x', asks)).toEqual([
      ['This chat', 'Today', ['h6', 'h5', 'h4', ['h3', 'h2', 'h1', 'h0']]],
    ])
    const batch = endedByDay(work, 'x', now, asks)[0]!.rows.at(-1)
    expect(batch).toMatchObject({ id: 'batch m1', text: 'Do m1', failed: 1 })
  })

  it('shows the newest of many, and the rest when asked', () => {
    const work = all(Array.from({ length: 40 }, (_, n) => task(`t${n}`, 'x', now - n * 1000)))
    const [group] = endedByDay(work, 'x', now, NO_ASKS)
    expect(group!.rows).toHaveLength(FIRST_ROWS)
    expect(group!.more).toBe(40 - FIRST_ROWS)
    expect(days(work, 'x', NO_ASKS, new Set([group!.key]))[0]![2]).toHaveLength(40)
  })
})
