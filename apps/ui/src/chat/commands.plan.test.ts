import { describe, expect, it } from 'vitest'
import { commandsFor, ownCommand } from './commands'

describe('/plan', () => {
  it('is not offered, neither the box’s own nor an agent’s', () => {
    const theirs = [{ name: 'plan', description: 'Their plan mode' }]
    expect(commandsFor(theirs, true, {}).some((one) => one.name === 'plan')).toBe(false)
    expect(ownCommand('/plan', true, {})).toBeNull()
  })
})
