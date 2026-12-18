import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item, PlanMode } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }
const mirror = () => new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })

const started = (id: string, plan?: PlanMode): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt: 1000, ...(plan ? { plan } : {}) },
})
const completed = (
  turnId: string,
  status: 'completed' | 'interrupted' | 'failed' = 'completed',
): DomainEvent => ({ type: 'turn.completed', turnId, status, completedAt: 4000 })
const done = (turnId: string, over: Partial<Item> & Pick<Item, 'id' | 'type'>): DomainEvent => ({
  type: 'item.completed',
  item: { turnId, status: 'completed', createdAt: 1000, ...over },
})
const said = (turnId: string, id: string, text: string) =>
  done(turnId, { id, type: 'message', role: 'assistant', text })
const asked = (turnId: string, id: string, text: string) =>
  done(turnId, { id, type: 'message', role: 'user', text })
const log = (events: DomainEvent[]): Entry[] =>
  events.map((event, index) => ({ seq: index + 1, event }))

const run = (events: DomainEvent[]) => {
  const chat = mirror()
  for (const [index, event] of events.entries()) chat.apply(event, index + 1)
  return chat
}
const texts = (chat: ChatMirror) =>
  chat.history().items.flatMap((item) => (item.kind === 'text' ? [item] : []))

describe('plans in the chat', () => {
  it('shows a plan the agent’s own plan mode handed back as a plan', () => {
    const chat = run([
      started('t1', 'native'),
      asked('t1', 'u1', 'Plan it'),
      said('t1', 'm1', 'Looking around.'),
      done('t1', { id: 'p1', type: 'plan', text: '# Plan\n\n1. Do it' }),
      said('t1', 'm2', 'The plan is ready.'),
      completed('t1'),
    ])
    expect(texts(chat)).toEqual([
      { id: 'm1', kind: 'text', text: 'Looking around.' },
      { id: 'p1', kind: 'text', text: '# Plan\n\n1. Do it', plan: 'native' },
      { id: 'm2', kind: 'text', text: 'The plan is ready.' },
    ])
  })

  it('takes the last words of a plan turn as its plan where the agent was only told to plan', () => {
    const chat = run([
      started('t1', 'instructed'),
      asked('t1', 'u1', 'Plan it'),
      said('t1', 'm1', 'Looking around.'),
      said('t1', 'm2', '# Plan\n\n1. Do it'),
      completed('t1'),
    ])
    expect(texts(chat)).toEqual([
      { id: 'm1', kind: 'text', text: 'Looking around.' },
      { id: 'm2', kind: 'text', text: '# Plan\n\n1. Do it', plan: 'plain' },
    ])
  })

  it('takes them as the plan of a native plan turn that handed none back on its own', () => {
    const chat = run([started('t1', 'native'), said('t1', 'm1', 'Here is how.'), completed('t1')])
    expect(texts(chat)).toEqual([{ id: 'm1', kind: 'text', text: 'Here is how.', plan: 'native' }])
  })

  it('takes the last words when the plan item came with none', () => {
    const chat = run([
      started('t1', 'native'),
      done('t1', { id: 'p1', type: 'plan', text: '' }),
      said('t1', 'm1', 'The plan is ready.'),
      completed('t1'),
    ])
    const rows = texts(chat)
    expect(rows.find((row) => row.id === 'p1')).not.toHaveProperty('plan')
    expect(rows.find((row) => row.id === 'm1')).toMatchObject({ plan: 'native' })
  })

  it('keeps the agent’s own plan file out of a plan turn’s changed files', () => {
    const write = (id: string, path: string) =>
      done('t1', {
        id,
        type: 'file_change',
        path,
        text: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,1 @@\n+# Plan`,
      })
    const chat = run([
      started('t1', 'native'),
      write('w1', 'C:/Users/dev/.claude/plans/plan.md'),
      done('t1', { id: 'p1', type: 'plan', text: '# Plan' }),
      completed('t1'),
    ])
    const turn = chat.history().items.find((item) => item.kind === 'turn')
    expect(turn).toMatchObject({ kind: 'turn', files: [] })
    const ordinary = run([started('t1'), write('w1', 'E:/work/app/README.md'), completed('t1')])
    expect(ordinary.history().items.find((item) => item.kind === 'turn')).toMatchObject({
      files: [expect.objectContaining({ path: 'README.md' })],
    })
  })

  it('makes no plan of a plan turn that was stopped, or of an ordinary turn', () => {
    const stopped = run([
      started('t1', 'instructed'),
      said('t1', 'm1', 'Half a plan'),
      completed('t1', 'interrupted'),
    ])
    expect(texts(stopped)[0]).not.toHaveProperty('plan')
    const ordinary = run([started('t1'), said('t1', 'm1', 'Done.'), completed('t1')])
    expect(texts(ordinary)[0]).not.toHaveProperty('plan')
  })

  it('opens a chat in plan mode when its newest turn planned, and out of it when not', () => {
    const planned = mirror()
    planned.replay(log([started('t1', 'native'), said('t1', 'm1', 'Plan'), completed('t1')]))
    expect(planned.history().info.setup.plan).toBe(true)
    const built = mirror()
    built.replay(
      log([
        started('t1', 'native'),
        said('t1', 'm1', 'Plan'),
        completed('t1'),
        started('t2'),
        said('t2', 'm2', 'Built'),
        completed('t2'),
      ]),
    )
    expect(built.history().info.setup).not.toHaveProperty('plan')
  })

  it('leaves plan mode as the window has it after a read with no turn in it', () => {
    const chat = mirror()
    chat.replay(log([started('t1', 'native'), said('t1', 'm1', 'Plan'), completed('t1')]))
    chat.patchInfo({ setup: { ...chat.info.setup, plan: false } })
    chat.replay([])
    expect(chat.history().info.setup.plan).toBe(false)
  })
})
