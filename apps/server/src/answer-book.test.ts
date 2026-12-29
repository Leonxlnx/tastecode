import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_KEPT_MS, AnswerBook, MOST_ANSWERS } from './answer-book.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const answers = { failures: true }

describe('AnswerBook', () => {
  it('does the same thing once while it is worked on, and gives everyone its answer', async () => {
    const book = new AnswerBook()
    let finish!: (value: string) => void
    const work = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    const first = book.once('a', work, answers)
    const second = book.once('a', work, answers)
    finish('done')
    await expect(Promise.all([first, second])).resolves.toEqual(['done', 'done'])
    await expect(book.once('a', work, answers)).resolves.toBe('done')
    expect(work).toHaveBeenCalledTimes(1)
  })

  it('gives a refusal again to the same question, and lets a new try ask anew', async () => {
    const book = new AnswerBook()
    const refused = vi.fn(async () => {
      throw new Error('no')
    })
    for (const failures of [true, false]) {
      refused.mockClear()
      const key = String(failures)
      await expect(book.once(key, refused, { failures })).rejects.toThrow('no')
      await expect(book.once(key, refused, { failures })).rejects.toThrow('no')
      expect(refused).toHaveBeenCalledTimes(failures ? 1 : 2)
    }
  })

  it('forgets old answers, and never what is still worked on', async () => {
    const book = new AnswerBook()
    const running = vi.fn(() => new Promise<string>(() => {}))
    void book.once('running', running, answers)
    const work = vi.fn(async () => 'done')
    await book.once('old', work, answers)
    vi.advanceTimersByTime(ANSWER_KEPT_MS + 1)
    await book.once('old', work, answers)
    expect(work).toHaveBeenCalledTimes(2)

    for (let n = 0; n <= MOST_ANSWERS; n += 1) await book.once(`n${n}`, work, answers)
    work.mockClear()
    await book.once('old', work, answers)
    await book.once(`n${MOST_ANSWERS}`, work, answers)
    expect(work).toHaveBeenCalledTimes(1)
    void book.once('running', running, answers)
    expect(running).toHaveBeenCalledTimes(1)
  })
})
