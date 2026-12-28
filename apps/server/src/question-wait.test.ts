import type { QuestionSettings, UserInputQuestion, UserInputRequest } from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteFor, QUESTIONS_OFF_NOTE, QuestionWait, unansweredNote } from './question-wait.js'

const choice = (id: string, more: Partial<UserInputQuestion> = {}): UserInputQuestion => ({
  id,
  header: id,
  question: `${id}?`,
  allowOther: true,
  secret: false,
  options: [{ label: 'Red', description: 'Red' }],
  ...more,
})
const request = (id: string, questions = [choice('colour')]): UserInputRequest => ({
  id,
  turnId: 'turn',
  questions,
  autoResolutionMs: null,
  createdAt: 0,
})

const MINUTE = 60_000

function harness(settings: QuestionSettings) {
  const chat = { settings }
  const answered: { id: string; answers: Record<string, string[]>; by: string }[] = []
  const wait = new QuestionWait({
    settings: () => chat.settings,
    answer: (_threadId, id, answers, by) => void answered.push({ id, answers, by }),
    log: () => {},
  })
  return { chat, answered, wait }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('a question nobody answers', () => {
  it('is let go once its time is up, and says for how long it stood', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: 5 })
    expect(wait.asked('chat', request('q'))).toBe(false)
    vi.advanceTimersByTime(5 * MINUTE - 1)
    expect(answered).toEqual([])
    vi.advanceTimersByTime(1)
    expect(answered).toEqual([{ id: 'q', answers: { colour: [unansweredNote(5)] }, by: 'wait' }])
    expect(wait.resolved('chat', 'q')).toEqual({ by: 'wait', waitedMinutes: 5 })
  })

  it('waits for good without a time', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: null })
    wait.asked('chat', request('q'))
    expect(wait.left('chat', 'q')).toBeNull()
    vi.advanceTimersByTime(24 * 60 * MINUTE)
    expect(answered).toEqual([])
  })

  it('is left alone once the person answered', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: 1 })
    wait.asked('chat', request('q'))
    expect(wait.resolved('chat', 'q')).toBeUndefined()
    vi.advanceTimersByTime(5 * MINUTE)
    expect(answered).toEqual([])
  })

  it('starts its time over while the person is on it', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: 2 })
    wait.asked('chat', request('q'))
    vi.advanceTimersByTime(1.5 * MINUTE)
    expect(wait.left('chat', 'q')).toEqual({ leftMs: 0.5 * MINUTE, ofMs: 2 * MINUTE })
    wait.held('chat', 'q')
    expect(wait.left('chat', 'q')).toEqual({ leftMs: 2 * MINUTE, ofMs: 2 * MINUTE })
    vi.advanceTimersByTime(1.5 * MINUTE)
    expect(answered).toEqual([])
    vi.advanceTimersByTime(0.5 * MINUTE)
    expect(answered).toHaveLength(1)
  })

  it('goes by a new time from the moment it is set', () => {
    const { chat, answered, wait } = harness({ ask: true, waitMinutes: null })
    wait.asked('chat', request('q'))
    vi.advanceTimersByTime(30 * MINUTE)
    chat.settings = { ask: true, waitMinutes: 3 }
    wait.changed('chat')
    expect(answered).toEqual([])
    vi.advanceTimersByTime(3 * MINUTE)
    expect(answered).toHaveLength(1)
    expect(wait.resolved('chat', 'q')).toEqual({ by: 'wait', waitedMinutes: 3 })
  })

  it('goes with its session', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: 1 })
    wait.asked('chat', request('q'))
    wait.forget('chat')
    vi.advanceTimersByTime(5 * MINUTE)
    expect(answered).toEqual([])
    expect(wait.chats()).toEqual([])
  })

  it('is given no answer when the note is refused, then left to the person', () => {
    const { answered, wait } = harness({ ask: true, waitMinutes: 1 })
    for (let time = 0; time < 3; time++) {
      wait.asked('chat', request('q'))
      vi.advanceTimersByTime(MINUTE)
      wait.resolved('chat', 'q')
    }
    expect(answered.map((one) => one.answers)).toEqual([{ colour: [unansweredNote(1)] }, {}])
  })
})

describe('with questions turned off', () => {
  it('tells the agent to decide, and shows the person nothing', async () => {
    const { answered, wait } = harness({ ask: false, waitMinutes: 5 })
    expect(wait.asked('chat', request('q'))).toBe(true)
    // Not from inside the engine's own ask.
    expect(answered).toEqual([])
    await Promise.resolve()
    expect(answered).toEqual([{ id: 'q', answers: { colour: [QUESTIONS_OFF_NOTE] }, by: 'off' }])
    expect(wait.resolved('chat', 'q')).toEqual({ by: 'off', unseen: true })
  })

  it('still asks for what only the person can give', () => {
    const { wait } = harness({ ask: false, waitMinutes: null })
    expect(wait.asked('chat', request('key', [choice('key', { secret: true })]))).toBe(false)
    expect(wait.asked('chat', request('field', [choice('name', { options: null })]))).toBe(false)
  })

  it('lets go of a question that was open', () => {
    const { chat, answered, wait } = harness({ ask: true, waitMinutes: null })
    wait.asked('chat', request('q'))
    chat.settings = { ask: false, waitMinutes: null }
    wait.changed('chat')
    expect(answered).toHaveLength(1)
    expect(wait.resolved('chat', 'q')).toEqual({ by: 'off' })
  })
})

it('never puts the note where it would be taken for the value itself', () => {
  const asked = request('q', [
    choice('colour'),
    choice('password', { secret: true }),
    choice('name', { options: null }),
    choice('fixed', { allowOther: false }),
  ])
  expect(noteFor(asked, 'note')).toEqual({ colour: ['note'] })
})
