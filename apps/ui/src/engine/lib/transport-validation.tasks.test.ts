import { describe, expect, it } from 'vitest'
import { parseChannelData, parseMethodResult } from './transport-validation.js'

const task = (id: string, description: string) => ({
  threadId: 'th1',
  id,
  description,
  startedAt: 5,
})

describe('a background task list with one row the contract refuses', () => {
  const good = task('b1', 'python -m http.server 8765')
  const other = task('b2', 'npm run dev')
  // A text past the contract's 2000 characters, an id past its 200, and a row that is no row.
  const bad = [task('long', 'x'.repeat(2001)), task('y'.repeat(201), 'id too long'), 'nonsense']

  it('keeps the other rows of a push', () => {
    expect(parseChannelData('backgroundTasks.changed', { tasks: [good, ...bad, other] })).toEqual({
      tasks: [good, other],
    })
  })

  it('keeps the other rows of the list read', () => {
    expect(parseMethodResult('backgroundTasks.list', { tasks: [bad[0], good] })).toEqual({
      tasks: [good],
    })
  })

  it('still refuses what is no list at all', () => {
    expect(() => parseChannelData('backgroundTasks.changed', { tasks: 'none' })).toThrow()
    expect(() => parseMethodResult('backgroundTasks.list', null)).toThrow()
  })
})
