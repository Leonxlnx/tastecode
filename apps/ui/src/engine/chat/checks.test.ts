import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import type { DomainEvent, Subagent } from '../core/dev'
import { createChecks } from './checks'
import { ChatMirror } from './mirror'

const mirrorOf = () =>
  new ChatMirror({
    cwd: 'E:/work',
    setup: { agent: '', model: '', effort: '', mode: 'ask' },
    now: () => 5_000,
  })
const turn = (id: string): DomainEvent[] => [
  {
    type: 'turn.started',
    turn: { id, threadId: 'th', status: 'running', createdAt: 1_000 },
  },
  { type: 'turn.completed', turnId: id, status: 'completed', completedAt: 2_000 },
]
const check = (id: string, over: Partial<Subagent> = {}, turnId = 't1'): DomainEvent => ({
  type: 'item.completed',
  item: {
    id,
    turnId,
    type: 'tool_call',
    status: 'completed',
    text: 'subagent\n{"prompt":"Looks over what a turn changed"}',
    createdAt: 3_000,
    subagent: {
      id: 'a1',
      name: 'Check',
      state: 'running',
      provider: 'acp',
      agent: 'kimi',
      model: 'k3',
      check: true,
      ...over,
    },
  },
})
const at = (events: DomainEvent[], from = 1) => events.map((event, i) => ({ seq: from + i, event }))
const checksOf = (mirror: ChatMirror, turnId = 't1') => {
  const row = mirror.items.find((item) => item.id === `turn:${turnId}`)
  return row?.kind === 'turn' ? row.checks : undefined
}

describe('a check of a turn', () => {
  it('stands on the turn it looks at, not among the steps of the one under way', () => {
    const mirror = mirrorOf()
    mirror.replay(at([...turn('t1'), turn('t2')[0]!]))
    mirror.apply(check('c1'), 10)
    expect(checksOf(mirror)).toEqual([
      { id: 'c1', agent: 'acp:kimi', model: 'k3', state: 'running', at: 3_000 },
    ])
    expect(mirror.items.map((item) => item.id)).toEqual(['turn:t1'])
    // The window hears of the turn's row alone.
    expect(mirror.drain().events).toEqual([{ item: expect.objectContaining({ id: 'turn:t1' }) }])

    mirror.apply(
      check('c1', {
        state: 'completed',
        durationMs: 9_000,
        summary: '- `a.ts:1` Wrong.',
        changedFiles: ['E:\\work\\src\\b.ts', 'E:/other/c.ts'],
      }),
      11,
    )
    expect(checksOf(mirror)).toEqual([
      {
        id: 'c1',
        agent: 'acp:kimi',
        model: 'k3',
        state: 'done',
        at: 3_000,
        ms: 9_000,
        report: '- `a.ts:1` Wrong.',
        // As the chat's other files are shown: from its folder.
        changed: ['src/b.ts', 'E:/other/c.ts'],
      },
    ])
  })

  it('waits for a turn on an earlier page, and keeps what that page has of it', () => {
    const older = mirrorOf()
    older.replay(at([...turn('t1'), check('c1', { state: 'completed', summary: 'One.' })]))
    const mirror = mirrorOf()
    mirror.replay(at([check('c2'), ...turn('t2')], 20))
    expect(mirror.items.map((item) => item.id)).toEqual(['turn:t2'])
    mirror.prepend(older.history().items, older.info)
    expect(checksOf(mirror)?.map((one) => [one.id, one.state])).toEqual([
      ['c1', 'done'],
      ['c2', 'running'],
    ])
    mirror.apply(check('c2', { state: 'interrupted' }), 40)
    expect(checksOf(mirror)?.map((one) => [one.id, one.state])).toEqual([
      ['c1', 'done'],
      ['c2', 'stopped'],
    ])
    expect(checksOf(mirror, 't2')).toBeUndefined()
  })

  it('waits on across pages: a middle one has the check, an earlier one its turn', () => {
    const page = (events: DomainEvent[], from: number) => {
      const part = mirrorOf()
      part.replay(at(events, from))
      return part
    }
    const mirror = page([...turn('t3'), check('c2')], 40)
    const put = (part: ChatMirror) =>
      mirror.prepend(part.history().items, part.info, part.checksOfEarlier)
    put(
      page([...turn('t2'), check('c1', { state: 'completed', summary: 'One.' }), check('c2')], 20),
    )
    expect(mirror.items.map((item) => item.id)).toEqual(['turn:t2', 'turn:t3'])
    // Ended while the earlier pages were not read yet.
    mirror.apply(check('c2', { state: 'interrupted' }), 60)
    put(page(turn('t1'), 1))
    expect(checksOf(mirror)?.map((one) => [one.id, one.state, one.report])).toEqual([
      ['c1', 'done', 'One.'],
      ['c2', 'stopped', undefined],
    ])
  })
})

describe('asking for a check', () => {
  function service(answer: () => Promise<unknown>) {
    const asked: Array<[string, unknown]> = []
    const told: HostMessage[] = []
    const checks = createChecks({
      request: ((method: string, params: unknown) => {
        asked.push([method, params])
        return answer()
      }) as never,
      emit: (message) => told.push(message),
      threadOf: (ui) => (ui === 'chat' ? 'thread' : undefined),
      why: (error) => (error instanceof Error ? error.message : 'No reason'),
    })
    return { checks, asked, told }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve))

  it('names the turn and the agent as the server knows them', async () => {
    const { checks, asked, told } = service(async () => ({ itemId: 'c1' }))
    checks.handle({
      type: 'chat.check',
      id: 'q1',
      chat: 'chat',
      turn: 'turn:t1',
      agent: 'acp:kimi',
      model: 'k3',
    })
    await settle()
    expect(asked).toEqual([
      [
        'thread.checkTurn',
        { threadId: 'thread', turnId: 't1', provider: 'acp', agent: 'kimi', model: 'k3' },
      ],
    ])
    expect(told).toEqual([{ type: 'chat.checkStarted', id: 'q1', ok: true }])
    checks.handle({ type: 'chat.stopCheck', chat: 'chat', check: 'c1' })
    expect(asked[1]).toEqual(['thread.stopCheck', { threadId: 'thread', itemId: 'c1' }])
  })

  it('says why one could not start', async () => {
    const { checks, told } = service(async () => {
      throw new Error('This turn changed no files.')
    })
    checks.handle({ type: 'chat.check', id: 'q1', chat: 'chat', turn: 'turn:t1', agent: 'codex' })
    await settle()
    expect(told).toEqual([
      { type: 'chat.checkStarted', id: 'q1', ok: false, error: 'This turn changed no files.' },
    ])
  })
})
