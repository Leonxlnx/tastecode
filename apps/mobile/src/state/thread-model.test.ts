import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '@harness/contracts'
import { modelFrom, ThreadModel, type HistoryEntry } from './thread-model'

const turn = (id: string, createdAt = 1): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 't', status: 'running', createdAt },
})

const item = (patch: Partial<Item> & Pick<Item, 'id'>): Item => ({
  turnId: 'turn-1',
  type: 'message',
  status: 'started',
  role: 'assistant',
  createdAt: 1,
  ...patch,
})

describe('thread model', () => {
  it('keeps an undo from history after a page load and scopes it to its original turn', () => {
    const older = new ThreadModel()
    older.apply(turn('old'))
    older.apply({ type: 'turn.completed', turnId: 'old', status: 'completed' })
    const model = new ThreadModel()
    model.apply(turn('current'))
    model.apply({ type: 'turn.completed', turnId: 'current', status: 'completed' })
    model.apply({ type: 'diff.updated', turnId: 'current', diff: '' })
    model.prepend(older)
    expect(model.view()).toMatchObject({
      latestTurn: 'current',
      lastDiff: { turnId: 'current', changed: false },
    })
    model.apply({ type: 'diff.updated', turnId: 'current', diff: '+line' })
    expect(model.view().lastDiff?.changed).toBe(true)
    model.apply(turn('next'))
    expect(model.view().latestTurn).toBe('next')
  })

  it('replaces the prompt shown at once with the computer’s copy under the same id', () => {
    const model = new ThreadModel()
    model.addLocalMessage('local:1', 'Fix the tests', [])
    expect(model.view().items).toEqual([expect.objectContaining({ id: 'local:1', turnId: '' })])
    model.apply(turn('turn-1'))
    model.apply({
      type: 'item.completed',
      item: item({ id: 'local:1', role: 'user', status: 'completed', text: 'Fix the tests' }),
    })
    // The queued reply can arrive after the live event that started this prompt.
    model.removeLocalMessage('local:1')
    expect(model.view().items).toEqual([
      expect.objectContaining({ id: 'local:1', turnId: 'turn-1', role: 'user' }),
    ])
  })

  it('streams deltas into the reply and keeps them when completion carries no text', () => {
    const model = new ThreadModel()
    model.apply(turn('turn-1'))
    model.apply({ type: 'item.started', item: item({ id: 'a' }) })
    model.apply({ type: 'item.delta', turnId: 'turn-1', itemId: 'a', textDelta: 'Hel' })
    model.apply({ type: 'item.delta', turnId: 'turn-1', itemId: 'a', textDelta: 'lo' })
    expect(model.view().items[0]?.text).toBe('Hello')
    model.apply({ type: 'item.completed', item: item({ id: 'a', status: 'completed' }) })
    expect(model.view().items[0]).toMatchObject({ text: 'Hello', status: 'completed' })
    // A late delta never reopens finished work.
    model.apply({ type: 'item.delta', turnId: 'turn-1', itemId: 'a', textDelta: '!' })
    expect(model.view().items[0]?.text).toBe('Hello')
  })

  it('creates a reply from a delta that arrives before its start', () => {
    const model = new ThreadModel()
    model.apply(turn('turn-1'))
    model.apply({ type: 'item.delta', turnId: 'turn-1', itemId: 'b', textDelta: 'Hi' })
    expect(model.view().items).toEqual([
      expect.objectContaining({ id: 'b', role: 'assistant', text: 'Hi', status: 'started' }),
    ])
  })

  it('tracks approvals and questions until they are answered or the turn ends', () => {
    const model = new ThreadModel()
    model.apply(turn('turn-1'))
    model.apply({
      type: 'approval.requested',
      request: { id: 'ap', kind: 'command', command: 'rm -rf build', createdAt: 2 },
    })
    model.apply({
      type: 'user_input.requested',
      request: {
        id: 'q',
        turnId: 'turn-1',
        questions: [
          {
            id: 'x',
            header: 'Pick',
            question: 'Which?',
            allowOther: false,
            secret: false,
            options: null,
          },
        ],
        autoResolutionMs: null,
        createdAt: 2,
      },
    })
    expect(model.view().approvals).toHaveLength(1)
    expect(model.view().userInputs).toHaveLength(1)
    model.apply({ type: 'user_input.resolved', id: 'q' })
    model.apply({ type: 'turn.completed', turnId: 'turn-1', status: 'completed', completedAt: 9 })
    const view = model.view()
    expect(view.approvals).toEqual([])
    expect(view.userInputs).toEqual([])
    expect(view.running).toBe(false)
    expect(view.turnEnded['turn-1']).toBe(9)
  })

  it('stops showing work as live when its turn ends without completing it', () => {
    const model = new ThreadModel()
    model.apply(turn('turn-1'))
    model.apply({
      type: 'item.started',
      item: item({ id: 'cmd', type: 'command', command: 'npm test' }),
    })
    model.apply({ type: 'turn.completed', turnId: 'turn-1', status: 'interrupted' })
    expect(model.view().items[0]?.status).toBe('completed')
  })

  it('puts older turns before the shown ones without duplicating an item', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'item.completed',
      item: item({ id: 'new', status: 'completed', text: 'b' }),
    })
    const older = new ThreadModel()
    older.apply({
      type: 'item.completed',
      item: item({ id: 'old', status: 'completed', text: 'a' }),
    })
    older.apply({
      type: 'item.completed',
      item: item({ id: 'new', status: 'completed', text: 'b' }),
    })
    model.prepend(older)
    expect(model.view().items.map((entry) => entry.id)).toEqual(['old', 'new'])
    model.apply({ type: 'item.delta', turnId: 'turn-1', itemId: 'new', textDelta: 'x' })
    expect(model.view().items[1]?.text).toBe('b')
  })

  it('puts a turn that is on two pages together', () => {
    const log = (events: DomainEvent[]): HistoryEntry[] =>
      events.map((event, index) => ({ seq: index + 1, event }))
    const step = (id: string, status: Item['status'] = 'completed'): DomainEvent => ({
      type: status === 'started' ? 'item.started' : 'item.completed',
      item: item({ id, type: 'command', status, text: id }),
    })
    const prompt: DomainEvent = {
      type: 'item.completed',
      item: item({ id: 'ask', role: 'user', status: 'completed', text: 'Do it all' }),
    }
    const end: DomainEvent = { type: 'turn.completed', turnId: 'turn-1', status: 'completed' }
    const model = modelFrom(log([turn('turn-1'), step('late'), end]), log([prompt]))
    const ids = () => model.view().items.map((entry) => entry.id)
    // The prompt stands above the steps it asked for until its own page is there.
    expect(ids()).toEqual(['ask', 'late'])
    model.prepend(modelFrom(log([turn('turn-1'), step('middle', 'started')]), log([prompt])))
    expect(ids()).toEqual(['ask', 'middle', 'late'])
    // The turn has ended, whatever the older page still holds open.
    expect(model.view().items[1]).toMatchObject({ id: 'middle', status: 'completed' })
    model.prepend(
      modelFrom(log([turn('turn-0'), step('before'), turn('turn-1'), prompt, step('first')])),
    )
    expect(ids()).toEqual(['before', 'ask', 'first', 'middle', 'late'])
  })

  it('records the model the provider reports working with', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'usage.updated',
      usage: {
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
        totalTokens: 2,
        model: 'gpt-terra',
      },
    })
    expect(model.view().model).toBe('gpt-terra')
  })

  it('returns the same view until something changes', () => {
    const model = new ThreadModel()
    const first = model.view()
    expect(model.view()).toBe(first)
    model.apply(turn('turn-1'))
    expect(model.view()).not.toBe(first)
  })
})
