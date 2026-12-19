import { describe, expect, it } from 'vitest'
import type { DomainEvent } from '../core/dev'
import { ChatMirror, type Entry } from './mirror'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const, plan: true }

const turn: DomainEvent[] = [
  {
    type: 'turn.started',
    turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1000, plan: 'native' },
  },
  {
    type: 'item.completed',
    item: {
      id: 'p1',
      turnId: 't1',
      type: 'plan',
      status: 'completed',
      createdAt: 1000,
      text: '# Plan',
    },
  },
  { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 4000 },
]
const log = (events: DomainEvent[]): Entry[] =>
  events.map((event, index) => ({ seq: index + 1, event }))

const planned = () => {
  const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
  // The turn as the window watched it (live).
  chat.apply(turn[0]!, 1)
  return chat
}

describe('plan mode switched off during a plan turn', () => {
  // The window watched the turn live and Full access was picked in the middle of it.
  const watched = () => {
    const chat = planned()
    const { plan: _plan, ...rest } = chat.info.setup
    chat.patchInfo({ setup: { ...rest, mode: 'full' } })
    chat.apply(turn[1]!, 2)
    chat.apply(turn[2]!, 3)
    return chat
  }
  // The chat read anew (a reconnect, a rested tab opened again), as service.ts does it.
  const readAnew = (old: ChatMirror, keep: boolean) => {
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: old.info.setup, now: () => 5000 })
    if (keep && old.planWasChosen) chat.keepPlanChoice()
    chat.replay(log(turn))
    return chat
  }

  it('stays off when the chat is read anew', () => {
    const old = watched()
    expect(old.info.setup.plan).toBeUndefined()
    const chat = readAnew(old, true)
    expect(chat.info.setup.plan).toBeUndefined()
    expect(chat.info.setup.mode).toBe('full')
  })

  it('came back on without the kept choice (what the tester saw)', () => {
    expect(readAnew(watched(), false).info.setup.plan).toBe(true)
  })

  it('still comes back on in a chat whose newest turn planned when nothing was picked', () => {
    const chat = new ChatMirror({
      cwd: 'E:/work/app',
      setup: { agent: 'claude-code', model: '', effort: '', mode: 'ask' },
      now: () => 5000,
    })
    chat.replay(log(turn))
    expect(chat.info.setup.plan).toBe(true)
  })

  it('forgets the choice once a new turn starts in the window', () => {
    const old = watched()
    old.apply(
      {
        type: 'turn.started',
        turn: { id: 't2', threadId: 'th', status: 'running', createdAt: 6000 },
      },
      4,
    )
    expect(old.planWasChosen).toBe(false)
  })
})
