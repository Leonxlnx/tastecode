import { expect, it, vi } from 'vitest'
import { CloseQuestion, closeWarning } from './close-question.js'

function setup(programs: number, answers: boolean[] = []) {
  const event = { preventDefault: vi.fn() }
  const ask = vi.fn(async (_programs: number) => answers.shift() ?? false)
  const closed = vi.fn()
  const question: CloseQuestion = new CloseQuestion({
    busy: async () => programs,
    ask,
    // As a window does: closing it from code asks its listeners again.
    close: () => {
      if (!question.holds(event)) closed()
    },
  })
  return { question, event, ask, closed }
}

it('closes a window at once when nothing runs in its terminals', async () => {
  const { question, event, ask, closed } = setup(0)
  expect(question.holds(event)).toBe(true)
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
  expect(ask).not.toHaveBeenCalled()
})

it('keeps the window until the person says that the running programs may end', async () => {
  const { question, event, ask, closed } = setup(2, [false, true])
  question.holds(event)
  // A second press while the question is up asks nothing more.
  question.holds(event)
  await vi.waitFor(() => expect(ask).toHaveBeenCalledExactlyOnceWith(2))
  await Promise.resolve()
  expect(closed).not.toHaveBeenCalled()
  expect(event.preventDefault).toHaveBeenCalledTimes(2)

  question.holds(event)
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
  expect(ask).toHaveBeenCalledTimes(2)
})

it('says how many programs end', () => {
  expect(closeWarning(1)).toContain('A program is')
  expect(closeWarning(3)).toContain('3 programs are')
})
